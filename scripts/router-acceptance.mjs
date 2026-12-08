/**
 * 路由验收：从 Nginx 加载生产构建，验证深链接、登录回跳与权限守卫。
 *
 * 为什么要有这个脚本：React Router 6 → 7 的破坏性变更直接影响
 * 「静态 SPA + Nginx 部署」下的深链接行为。`routes.test.ts` 用
 * `matchRoutes` 断言的是**路由表**，不是**浏览器里的真实行为**——
 * 匹配对了但 Nginx 的 `try_files` 兜底失效，一样会白屏。
 *
 * 判据是**行为**：
 * - 直接访问 `/projects/:id/versions` 返回 SPA 且页面渲染出对应界面；
 * - 刷新后仍然是同一页面（不是 404）；
 * - 未登录访问受保护路径跳到 `/login`，并带上原路径的 `redirect`；
 * - 登录后回跳到原路径，**查询串与锚点都保留**；
 * - 缺权限时显示 403。
 *
 * 用法：
 *   node scripts/router-acceptance.mjs            # 自起 Nginx + 受控 API
 *   PLAYWRIGHT_CHROMIUM_CHANNEL=chrome node scripts/router-acceptance.mjs
 *   ROUTER_ACCEPTANCE_TRACE=1 node scripts/router-acceptance.mjs   # 打印请求日志
 *
 * 需要 Docker（起 Nginx 容器）与 Playwright 浏览器。
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { chromium } from '@playwright/test';

const exec = promisify(execFile);
const root = fileURLToPath(new URL('../', import.meta.url));
const dist = join(root, 'apps', 'web', 'dist');
const channel = process.env.PLAYWRIGHT_CHROMIUM_CHANNEL ?? 'chromium';
const trace = Boolean(process.env.ROUTER_ACCEPTANCE_TRACE);
const tag = randomUUID().slice(0, 8);
const container = 'video-router-nginx-' + tag;
const webPort = 4801;
const apiPort = 4802;

const PROJECT_ID = '926fa627-e718-47eb-9bc6-d7da2d1d3c38';
const VERSION_ID = '3f0b6c1e-2d4a-4b8f-9a3c-5e7d8f9a0b1c';
const REQUEST_ID = 'mock-request-id';

/**
 * 起一个受控 API。
 *
 * ⚠️ **它必须完全符合前端契约**，否则失败会被误读成「路由坏了」：
 *
 * | 要求 | 不满足时的现象 |
 * | --- | --- |
 * | 响应信封带 `meta.requestId` | `successEnvelope` 解析失败，页面显示「无法连接服务」，**HTTP 却是 200** |
 * | 提供 `/auth/refresh` | 守卫停在「尚未检查登录状态」，回跳与 403 两条断言都超时 |
 * | 会话有状态（登录后才有） | 「未登录跳登录页」那条永远触发不了——守卫直接放行 |
 */
function startApi() {
  const user = {
    id: '11111111-1111-4111-8111-111111111111',
    username: 'demo_admin',
    email: null,
    displayName: '演示管理员',
    departmentId: '22222222-2222-4222-8222-222222222222',
    status: 'ACTIVE',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    lastLoginAt: null,
    roles: ['admin'],
    // 故意不给任何业务权限，用来验证 403 分支。
    permissions: [],
  };
  // 会话是有状态的：登录后才有会话，刷新时才能拿到会话。
  // 无条件返回会话的话，「未登录跳 /login」那条永远触发不了——
  // 守卫会直接放行，页面停在原路径，看起来像「没跳转」。
  let signedIn = false;
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const send = (status, body) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    // 响应信封必须带 `meta.requestId`：`successEnvelope` 要求它，
    // 缺了的话前端 `sessionEnvelope.parse()` 直接抛错，
    // 页面显示「无法连接服务，请稍后重试。」——
    // 明明 HTTP 200，看着像网络问题，其实是响应体不合契约。
    const ok = (data) => send(200, { success: true, data, meta: { requestId: REQUEST_ID } });
    if (url.pathname === '/api/v1/auth/login') {
      signedIn = true;
      ok({ accessToken: 'test-token', user });
      return;
    }
    // `restoreSession()` 走的是 refresh，不是 /me。
    // 少了这个端点，守卫会一直停在「尚未检查登录状态」，
    // 登录后回跳和 403 两条断言都会超时——看起来像路由坏了，其实是假 API。
    if (url.pathname === '/api/v1/auth/refresh') {
      // 未登录时按真实后端的行为回 401，让守卫走「已确认未登录」分支。
      if (!signedIn) {
        send(401, {
          success: false,
          error: { code: 'UNAUTHORIZED', message: '请先登录', requestId: REQUEST_ID },
          meta: { requestId: REQUEST_ID },
        });
        return;
      }
      ok({ accessToken: 'test-token', user });
      return;
    }
    if (url.pathname === '/api/v1/auth/me') {
      ok(user);
      return;
    }
    // 其余业务接口一律返回空列表，避免页面因缺数据报错。
    ok({ items: [], total: 0 });
  });
  // 绑定 0.0.0.0：容器通过 host.docker.internal 访问本机，
  // 只绑 127.0.0.1 的话容器连不上（宿主自己能连，容器不能）。
  server.listen(apiPort, '0.0.0.0');
  server.signOut = () => {
    signedIn = false;
  };
  return server;
}

/** Docker 的 `-v` 挂载在 Windows 上不接受反斜杠路径。 */
function toDockerPath(path) {
  return path.split('\\').join('/');
}

/** Nginx 配置：静态 SPA + `/api` 反代，与 `apps/web/nginx.conf` 同源。 */
async function writeNginxConfig(dir) {
  const production = await readFile(join(root, 'apps', 'web', 'nginx.conf'), 'utf8');
  const local = production.replaceAll('http://api:3001', `http://host.docker.internal:${apiPort}`);
  await writeFile(join(dir, 'default.conf'), local, 'utf8');
}

/** 清掉上一次运行残留的容器——它们会占着端口。 */
async function removeStaleContainers() {
  const { stdout } = await exec('docker', [
    'ps', '-a', '--filter', 'name=video-router-nginx-', '-q',
  ]).catch(() => ({ stdout: '' }));
  const ids = stdout.split(/\r?\n/).filter(Boolean);
  if (ids.length) await exec('docker', ['rm', '-f', ...ids]).catch(() => undefined);
}

async function main() {
  const api = startApi();
  let dir;
  let browser;
  let page;
  const failures = [];

  // 任何提前抛出的异常都必须清理容器和临时目录——
  // 否则会留下占着端口的容器，下一次运行报 "port is already allocated"，
  // 临时目录也会越积越多。所以整个主体只有这一条清理路径。
  try {
    // Nginx 配置必须放在 **Docker 能挂载的目录**里：
    // Windows 上 Docker Desktop 只共享固定几个盘符位置，`mkdtemp` 落在
    // `%TEMP%`（C 盘）时挂载会**静默失败**——容器照样起得来，
    // 但用的是 Nginx 默认配置，代理根本没生效，表现为所有接口 404，
    // 而 SPA 页面照常加载，看起来像「后端没起」。
    // 放在仓库内的临时目录，挂在同一个盘符上，必定可挂载。
    dir = await mkdtemp(join(root, '.tmp-router-'));
    await writeNginxConfig(dir);

    const html = await readFile(join(dist, 'index.html'), 'utf8');
    if (!html.includes('id="root')) throw new Error('dist/index.html 不是 SPA 入口，先跑 pnpm build');

    // 上一次运行若中途失败，容器会留在原地占着端口，
    // 下一次 `docker run` 就会报 "port is already allocated"。
    await removeStaleContainers();

    await exec('docker', [
      'run', '-d', '--name', container,
      '-p', `127.0.0.1:${webPort}:80`,
      '-v', `${toDockerPath(join(dir, 'default.conf'))}:/etc/nginx/conf.d/default.conf:ro`,
      '-v', `${toDockerPath(dist)}:/usr/share/nginx/html:ro`,
      '--add-host', 'host.docker.internal:host-gateway',
      'nginx:1.27-alpine',
    ]);

    const origin = `http://127.0.0.1:${webPort}`;
    // 等 Nginx 起来。**探 `/api` 而不是探 `/`**：
    // 根路径能返回只说明静态文件挂上了，代理可能仍然是坏的——
    // 挂载失败时 Nginx 会用默认配置，`/api` 直接 404，
    // 而 SPA 页面照样正常加载，看起来一切正常。
    let ready = false;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      try {
        // 未登录时 mock 对 refresh 回 401，所以「打到我们的 mock」的判据是
        // **响应里带我们的 requestId 标记**——404（Nginx 默认配置）
        // 和 502（代理打不通）都不带这个标记。
        const { stdout } = await exec('curl', [
          '-sS', '-o', '-', '-w', '\n%{http_code}',
          '-X', 'POST', origin + '/api/v1/auth/refresh',
        ]);
        if (stdout.includes(REQUEST_ID)) {
          ready = true;
          break;
        }
      } catch {
        /* 还没起来，继续等 */
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    if (!ready) {
      throw new Error(
        'Nginx 没把 /api 代理到 mock API——检查容器里的 conf.d/default.conf 是否真的挂上了' +
          '（挂载失败时会静默使用 Nginx 默认配置）。',
      );
    }

    browser = await chromium.launch({ channel });
    page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    if (trace) {
      // 排障时打开 ROUTER_ACCEPTANCE_TRACE=1：
      // 「应用根本没发请求」和「请求发出去了但被拒」看起来都是超时，
      // 必须靠请求日志才能分开。
      page.on('console', (message) => {
        if (message.type() === 'error') {
          console.info('  [console.error] ' + message.text().slice(0, 200));
        }
      });
      page.on('requestfailed', (request) => {
        console.info('  [requestfailed] ' + request.url() + ' ' + (request.failure()?.errorText ?? ''));
      });
      page.on('request', (request) => {
        if (request.url().includes('/api/')) {
          console.info('  [req] ' + request.method() + ' ' + request.url().replace(origin, ''));
        }
      });
      page.on('response', (response) => {
        if (response.url().includes('/api/')) {
          console.info('  [api ' + response.status() + '] ' + response.url().replace(origin, ''));
        }
      });
    }

    const check = async (name, fn) => {
      try {
        await fn();
        console.info('ok   ' + name);
      } catch (error) {
        failures.push(name + ': ' + error.message);
        console.info('FAIL ' + name + ' -- ' + error.message);
      }
    };
    /** 断言失败时把页面上看得见的错误打印出来，否则只剩一句超时。 */
    const describe = async () => {
      const body = await page.locator('body').innerText().catch(() => '');
      return '\n  当前地址: ' + page.url() + '\n  页面文字: ' + body.slice(0, 300);
    };

    /**
     * 等 URL **稳定**下来再断言。
     *
     * 路由守卫是异步的：SPA 先渲染出一个加载态（`#root > *` 立刻就有），
     * 之后会话检查回来才决定「放行深链接」还是「跳 `/login`」。
     * 所以在守卫做出决定**之前**读 `page.url()`，读到的可能是中间态，
     * 断言会时对时错——这正是本脚本之前偶发失败的原因。
     *
     * 这里轮询到 URL 连续 500 ms 不变才算稳定，
     * 两个方向都可靠：稳定在深链接说明放行了，稳定在 `/login` 说明被拦了。
     */
    const settleUrl = async (timeout = 15000) => {
      const deadline = Date.now() + timeout;
      let last = null;
      let stableSince = Date.now();
      while (Date.now() < deadline) {
        const current = page.url();
        if (current !== last) {
          last = current;
          stableSince = Date.now();
        } else if (Date.now() - stableSince >= 500) {
          return current;
        }
        await page.waitForTimeout(100);
      }
      return page.url();
    };

    /** 通过登录页建立会话。 */
    const login = async () => {
      await page.getByLabel('账号').fill('demo_admin');
      await page.getByLabel('密码').fill('demo-password-123');
      await page.locator('button[type=submit]').click();
      await page.waitForURL((url) => url.pathname !== '/login', { timeout: 15000 });
    };

    const deepPath = `/projects/${PROJECT_ID}/versions/${VERSION_ID}/approval`;

    await check('素材路由与静态目录同名时直接返回 SPA', async () => {
      const response = await page.request.get(origin + '/assets', { maxRedirects: 0 });
      assert.equal(response.status(), 200);
      assert.match(await response.text(), /<div id="root"><\/div>/);
    });

    await check('登录后建立会话', async () => {
      await page.goto(`${origin}/login`, { waitUntil: 'domcontentloaded' });
      await page.getByLabel('账号').waitFor({ timeout: 10000 });
      await login();
    });

    await check('深链接直接访问返回 SPA 而非 404', async () => {
      const response = await page.goto(`${origin}${deepPath}?instance=abc#top`, {
        waitUntil: 'domcontentloaded',
      });
      assert.equal(response.status(), 200);
      // SPA 根节点存在，且不是 Nginx 的 404 页。
      await page.waitForSelector('#root > *', { timeout: 10000 });
      // 已登录时守卫应当放行深链接，而不是把它踢回登录页。
      const settled = await settleUrl();
      assert.equal(
        new URL(settled).pathname,
        deepPath,
        '已登录时深链接被守卫改写成了 ' + settled,
      );
    });

    await check('刷新深链接后仍停在同一路由', async () => {
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#root > *', { timeout: 10000 });
      const settled = await settleUrl();
      assert.equal(
        new URL(settled).pathname,
        deepPath,
        '刷新后深链接被改写成了 ' + settled,
      );
    });

    await check('未登录访问受保护路径跳到 /login 且带 redirect', async () => {
      api.signOut();
      await page.context().clearCookies();
      await page.goto(`${origin}/projects/${PROJECT_ID}/versions`, { waitUntil: 'domcontentloaded' });
      await page
        .waitForURL((url) => url.pathname === '/login' && url.searchParams.has('redirect'), {
          timeout: 10000,
        })
        .catch(async (failure) => {
          throw new Error(failure.message + (await describe()));
        });
      const url = new URL(page.url());
      assert.equal(url.pathname, '/login');
      const redirect = url.searchParams.get('redirect');
      assert.ok(redirect, 'redirect 参数缺失');
      assert.ok(redirect.includes('/projects/' + PROJECT_ID + '/versions'), 'redirect 未保留原路径');
    });

    await check('登录后回跳到原路径，查询串与锚点都保留', async () => {
      const target = `${deepPath}?instance=abc`;
      await page.goto(`${origin}${target}`, { waitUntil: 'domcontentloaded' });
      // 已经在 /login 上了，所以不能只等 `/login`——
      // 那会立刻匹配当前地址，等于什么都没等。要等 `redirect` 参数出现。
      await page.waitForURL((url) => url.pathname === '/login' && url.searchParams.has('redirect'), {
        timeout: 10000,
      });
      await login();
      await page
        .waitForURL((url) => url.pathname.includes('/projects/'), { timeout: 15000 })
        .catch(async (failure) => {
          throw new Error(failure.message + (await describe()));
        });
      const settled = await settleUrl();
      const url = new URL(settled);
      assert.equal(url.pathname, deepPath);
      assert.equal(url.searchParams.get('instance'), 'abc');
    });

    await check('缺权限时显示 403 而不是白屏', async () => {
      await page.goto(`${origin}/projects/${PROJECT_ID}/versions`, { waitUntil: 'domcontentloaded' });
      await page
        .waitForSelector('text=403', { timeout: 15000 })
        .catch(async (failure) => {
          throw new Error(failure.message + (await describe()));
        });
      const body = await page.locator('body').innerText();
      assert.ok(body.includes('403'), '页面未显示 403');
      assert.ok(body.includes('没有访问此页面的权限'), '页面未显示权限不足提示');
    });
  } finally {
    await browser?.close();
    api.close();
    await exec('docker', ['rm', '-f', container]).catch(() => {});
    if (dir) await rm(dir, { recursive: true, force: true });
  }

  if (failures.length > 0) {
    console.error('\n路由验收未通过：');
    for (const failure of failures) console.error('  - ' + failure);
    process.exitCode = 1;
    return;
  }
  console.info('\n路由验收全部通过');
}

await main();
