import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { chromium } from '@playwright/test';

import { graphConnectionError, nodeDefaults } from '../packages/contracts/dist/index.js';

const root = fileURLToPath(new URL('../', import.meta.url));

// The pre-check runs the built bundles, not the sources. A stale dist makes the
// measurement silently describe the previous version of the code.
async function assertBuildIsCurrent() {
  const targets = [
    {
      dist: join(root, 'apps', 'web', 'dist', 'index.html'),
      sources: [join(root, 'apps', 'web', 'src'), join(root, 'packages', 'contracts', 'src')],
      label: 'apps/web/dist',
    },
    {
      dist: join(root, 'apps', 'api', 'dist', 'server.js'),
      sources: [join(root, 'apps', 'api', 'src'), join(root, 'packages', 'contracts', 'src')],
      label: 'apps/api/dist',
    },
  ];
  for (const { dist, sources, label } of targets) {
    const built = await stat(dist).catch(() => null);
    if (!built) throw new Error(label + ' is missing -- run `pnpm build` first.');
    const newest = await newestMtime(sources);
    if (newest > built.mtimeMs) {
      throw new Error(
        label + ' is older than the sources -- run `pnpm build` before the pre-check.',
      );
    }
  }
}
async function newestMtime(paths) {
  const { readdir } = await import('node:fs/promises');
  let newest = 0;
  const walk = async (path) => {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      const full = join(path, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile()) newest = Math.max(newest, (await stat(full)).mtimeMs);
    }
  };
  for (const path of paths) await walk(path);
  return newest;
}

/**
 * 采样一次机器负载，和性能数字一起打印。
 *
 * 不记录负载就没法解释批次之间的差异：同一份代码在空闲机器和
 * 「同时跑着 pnpm build」的机器上，4× 节流下的画布帧率能差一倍以上
 * （实测 102–108 fps 对 41–44 fps）。没有负载数字，看到低帧率时
 * 分不清是回归还是被别的东西挤占了。
 *
 * Windows 用 tasklist 数进程，POSIX 用 ps。两个平台都只取总数和
 * Node/Chrome 进程数，不打印命令行——那可能带密钥。
 */
async function machineLoad() {
  const isWindows = process.platform === 'win32';
  try {
    if (isWindows) {
      const { stdout } = await exec('tasklist', ['/fo', 'csv', '/nh']);
      const rows = stdout.split('\n').filter(Boolean);
      const chrome = rows.filter((row) => /chrome/i.test(row)).length;
      const node = rows.filter((row) => /node/i.test(row)).length;
      return { processes: rows.length, chrome, node };
    }
    const { stdout } = await exec('ps', ['-eo', 'comm=']);
    const rows = stdout.split('\n').filter(Boolean);
    const chrome = rows.filter((row) => /chrome|chromium/i.test(row)).length;
    const node = rows.filter((row) => /node/i.test(row)).length;
    return { processes: rows.length, chrome, node };
  } catch {
    return { processes: -1, chrome: -1, node: -1 };
  }
}

/** 打印一条机器负载记录，和性能数字放在一起。 */
async function logLoad(label) {
  const load = await machineLoad();
  console.info(
    `load ${label} processes=${load.processes} node=${load.node} chrome=${load.chrome}`,
  );
  return load;
}
const api = join(root, 'apps', 'api');
const web = join(root, 'apps', 'web');
const requireApi = createRequire(join(api, 'package.json'));
const requireWeb = createRequire(join(web, 'package.json'));
const prisma = requireApi.resolve('prisma/build/index.js');
const vite = join(requireWeb.resolve('vite/package.json'), '..', 'bin', 'vite.js');
const exec = promisify(execFile);
const tag = randomUUID().slice(0, 8);
const pg = 'video-perf-db-' + tag;
const s3 = 'video-perf-s3-' + tag;
const bucket = 'video-perf';
const apiOrigin = 'http://127.0.0.1:4601';
const origin = 'http://127.0.0.1:4617';
const children = [];
const checkEditor = !process.argv.includes('--ai-only');
const playbackOnly = process.argv.includes('--playback-only');
if (!checkEditor && playbackOnly) throw new Error('Choose either --ai-only or --playback-only.');
const measureOnly = process.argv.includes('--measure-only');
const pacedInput = process.argv.includes('--paced-input');
const secret = () => randomBytes(32).toString('hex');
const checked = async (condition) => {
  for (let attempt = 0; attempt < 80; attempt++) {
    if (await condition().catch(() => false)) return;
    await setTimeout(250);
  }
  throw new Error('A benchmark service did not become ready.');
};
const ok = (url) => fetch(url, { signal: AbortSignal.timeout(800) }).then((r) => r.ok);
const start = (file, args, cwd, env) => {
  const child = spawn(process.execPath, [file, ...args], {
    cwd,
    env,
    windowsHide: true,
    stdio: 'ignore',
  });
  children.push(child);
};
async function mappedPort(name, port) {
  const { stdout } = await exec('docker', ['port', name, port + '/tcp']);
  return stdout.trim().split(':').at(-1);
}

async function drag(page, locator, delta, { timeline = false, beforeRelease, cpu } = {}) {
  if (timeline) {
    const scroll = page.locator('.nle-timeline-scroll');
    await scroll.scrollIntoViewIfNeeded();
    await scroll.evaluate((element) => {
      element.scrollLeft = 0;
    });
  }
  const box = await locator.boundingBox();
  assert.ok(box);
  const x = box.x + Math.min(timeline ? 76 : 18, box.width / 2);
  const y = box.y + box.height / 2;
  assert.ok(
    await locator.evaluate(
      (element, point) => element.contains(document.elementFromPoint(point.x, point.y)),
      { x, y },
    ),
  );
  await page.mouse.move(x, y);
  await page.mouse.down();
  await locator.evaluate((element) => {
    const node = element.closest('.react-flow__node') ?? element;
    const position = () => node.style.transform + '|' + node.style.left;
    let previous = position();
    const sample = { active: true, frames: [], updates: 0, inputs: 0 };
    window.dragSample = sample;
    const listen = (event) => {
      if ((event.buttons & 1) !== 0) sample.inputs++;
    };
    window.addEventListener('pointermove', listen, true);
    const tick = (time) => {
      if (!sample.active) {
        window.removeEventListener('pointermove', listen, true);
        return;
      }
      sample.frames.push(time);
      const next = position();
      if (next !== previous) sample.updates++;
      previous = next;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  let events = 0;
  const started = performance.now();
  const xAt = (progress) => x + delta * (0.5 - 0.5 * Math.cos(progress * 5 * Math.PI));
  if (pacedInput && cpu) {
    const pending = [];
    for (let point = 1; point <= 180; point++) {
      await setTimeout(Math.max(0, started + (point * 2000) / 180 - performance.now()));
      pending.push(
        cpu.send('Input.dispatchMouseEvent', {
          type: 'mouseMoved',
          x: xAt(point / 180),
          y,
          buttons: 1,
        }),
      );
    }
    await Promise.all(pending);
    events = pending.length;
  } else {
    while (performance.now() - started < 2000) {
      const progress = Math.min(1, (performance.now() - started) / 2000);
      await page.mouse.move(xAt(progress), y);
      events++;
    }
  }
  await page.mouse.move(x + delta, y);
  const metrics = await page.evaluate(() => {
    const { frames, updates, inputs } = window.dragSample;
    window.dragSample.active = false;
    const duration = frames.at(-1) - frames[0];
    const intervals = frames
      .slice(1)
      .map((time, index) => time - frames[index])
      .sort((a, b) => a - b);
    return {
      positionUpdatesPerSecond: +((1000 * updates) / duration).toFixed(2),
      animationFps: +((1000 * (frames.length - 1)) / duration).toFixed(2),
      animationP95Ms: +intervals[Math.ceil(0.95 * intervals.length) - 1].toFixed(1),
      deliveredMovesPerSecond: +((1000 * inputs) / duration).toFixed(2),
    };
  });
  beforeRelease?.();
  await page.mouse.up();
  return { ...metrics, events };
}

async function editorProbe(page, project, cpu) {
  await page.goto(origin + '/projects/' + project.id + '/versions');
  await page.getByRole('button', { name: '新建剪辑版本' }).click();
  await page.getByLabel('版本标题').fill('性能预检');
  await page.getByRole('button', { name: /创\s*建/ }).click();
  const lane = page.locator('.nle-lane[data-kind=video]').first();
  const card = page.locator('.nle-assets-grid article').filter({ hasText: '性能预检代理' });
  const saved = () =>
    page.waitForResponse(
      (r) => r.status() === 200 && r.request().method() === 'PUT' && r.url().endsWith('/timeline'),
    );
  const [initial] = await Promise.all([
    saved(),
    card.dragTo(lane, { targetPosition: { x: 2, y: 18 } }),
  ]);
  const clipStartMs = initial
    .request()
    .postDataJSON()
    .timeline.tracks.find(({ type }) => type === 'video').clips[0].timelineStartMs;
  assert.ok(clipStartMs < 80, 'The playback fixture must cover the initial playhead.');
  const ruler = page.getByLabel('时间标尺');
  await ruler.click({ position: { x: 14, y: 12 } });
  const canvas = page.getByLabel('时间线画面', { exact: true });
  await page.waitForFunction(
    () => document.querySelector('canvas[aria-label="时间线画面"]')?.dataset.frame,
  );
  await canvas.evaluate((element) => {
    window.previewSamples = [];
    new MutationObserver(() => {
      window.previewSamples.push(element.dataset.frame || null);
    }).observe(element, { attributes: true, attributeFilter: ['data-frame'] });
  });
  const ranges = [];
  page.on('request', (request) => {
    const range = request.headers().range;
    if (range && new URL(request.url()).pathname.endsWith('/fixture/proxy.mp4')) ranges.push(range);
  });
  for (const rate of [1, 4]) {
    await cpu.send('Emulation.setCPUThrottlingRate', { rate });
    // The load is recorded per rate, not per trial: what matters is whether
    // something else was competing for the CPU during the whole batch.
    await logLoad('playback rate=' + rate);
    for (let trial = 1; trial <= 3; trial++) {
      await ruler.click({ position: { x: 8, y: 12 } });
      await page.getByRole('button', { name: '播放', exact: true }).click();
      await setTimeout(750);
      ranges.length = 0;
      const sample = await page.evaluate(async () => {
        window.previewSamples = [];
        const start = performance.now();
        await new Promise((resolve) => setTimeout(resolve, 5000));
        const current = window.previewSamples;
        const timestamps = [...new Set(current.filter((value) => value !== null))].map(Number);
        const frames = timestamps.length;
        const spanMs = frames > 1 ? (Math.max(...timestamps) - Math.min(...timestamps)) / 1000 : 0;
        return {
          frames,
          fps: +((frames * 1000) / (performance.now() - start)).toFixed(2),
          sourceSpanMs: Math.round(spanMs),
          paintsWithoutDecodedFrame: current.filter((value) => value === null).length,
          canvasPaints: current.length,
        };
      });
      const rangeReads = { count: ranges.length, unique: new Set(ranges).size };
      await page.getByRole('button', { name: '暂停', exact: true }).click();
      assert.ok(sample.frames > 0);
      console.info('playback', JSON.stringify({ rate, trial, clipStartMs, ...sample, rangeReads }));
    }
  }

  await cpu.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  for (const { x, timeMs } of [
    { x: 360, timeMs: 4000 },
    { x: 90, timeMs: 1000 },
  ]) {
    await ruler.click({ position: { x, y: 12 } });
    await page.waitForFunction((target) => {
      const preview = document.querySelector('canvas[aria-label="时间线画面"]');
      return (
        preview?.dataset.decoder === 'webcodecs' &&
        Math.abs(Number(preview.dataset.frame) / 1000 - target) < 80
      );
    }, timeMs);
  }
  console.info('playback functional: forward and backward WebCodecs seeks while paused');

  if (playbackOnly) return;
  // Complete both playback rates before any gesture can move the source clip.
  const clip = page.locator('.nle-clip[data-kind=video]').first();
  for (const rate of [1, 4]) {
    await cpu.send('Emulation.setCPUThrottlingRate', { rate });
    await logLoad('timeline rate=' + rate);
    for (let trial = 1; trial <= 3; trial++) {
      const before = await clip.evaluate((element) => element.style.left);
      const [response, sample] = await Promise.all([
        saved(),
        drag(page, clip, parseInt(before, 10) > 70 ? -166 : 166, { timeline: true, cpu }),
      ]);
      assert.notEqual(before, await clip.evaluate((element) => element.style.left));
      assert.equal(response.status(), 200);
      console.info('timeline', JSON.stringify({ rate, trial, ...sample }));
    }
  }
}

async function aiProbe(page, db, project, cpu, mockNodes, builtIn = false) {
  const source = mockNodes.find(({ name }) => name === '空白图像');
  const sink = mockNodes.find(({ name }) => name === '合成视频');
  assert.ok(source && sink);
  const target = 'perf-53';
  // The fixture must carry edges. React Flow renders links on top of nodes, so a
  // 100-node graph with no links is the lightest possible case and does not
  // represent a real workflow. Alternate a source node (IMAGE output, slot 0)
  // with a sink node (input port "images", type IMAGE) so every edge resolves
  // to a real handle on both ends -- an edge to a non-existent port is not
  // rendered and would silently measure the no-edge case again.
  //
  // The pair is chosen so the edge is legal under the business rules: the
  // source output type must match the target input type. An illegal edge would
  // be rejected by the compiler, so the fixture would not represent a workflow
  // the product can actually run.
  const nodeCount = 100;
  const nodes = Array.from({ length: nodeCount }, (_, index) => {
    const definition = index % 2 === 0 ? source : sink;
    return {
      id: 'perf-' + index,
      type: definition.type,
      title: definition.name,
      mode: 'ALWAYS',
      pos: { x: (index % 12) * 230, y: Math.floor(index / 12) * 170 },
      params: nodeDefaults(definition),
      inputs: definition.inputs.map(({ name, type }) => ({ name, type })),
      outputs: definition.outputs,
    };
  });
  const links = Array.from({ length: nodeCount / 2 - 1 }, (_, index) => ({
    id: 'perf-link-' + index,
    from: { node: 'perf-' + index * 2, slot: 0 },
    to: { node: 'perf-' + (index * 2 + 1), name: 'images' },
  }));
  const graphJson = {
    version: 1,
    links,
    outputs: [],
    nodes,
  };
  // The edges must be legal: an illegal edge is rejected by the compiler, so
  // the fixture would measure a graph the product refuses to run.
  for (const link of links) {
    const error = graphConnectionError(graphJson, mockNodes, link);
    assert.equal(error, null, 'fixture edge must be legal: ' + (error ?? ''));
  }
  const workflow = await db.aIWorkflow.create({
    data: {
      name: builtIn ? '只读性能夹具' : '画布性能夹具',
      kind: 'LOCAL_COMFY',
      graphJson,
      createdById: project.ownerId,
      departmentId: project.departmentId,
      isBuiltin: builtIn,
    },
  });
  await page.goto(origin + '/ai/workflows/' + workflow.id);
  await page.waitForFunction(() => document.querySelectorAll('.react-flow__node').length === 100);
  await page.locator('.react-flow__controls-fitview').click();
  await setTimeout(550);
  // The edges must actually be on screen: an edge whose handle ids do not match
  // a real port is silently skipped by React Flow, which would put us back to
  // measuring the no-edge case while the fixture claims to have links.
  const renderedEdges = await page.locator('.react-flow__edge').count();
  const renderedHandles = await page.locator('.react-flow__handle').count();
  const handleIds = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.react-flow__handle'))
      .slice(0, 6)
      .map((handle) => handle.getAttribute('data-handleid')),
  );
  assert.equal(
    renderedEdges,
    links.length,
    'fixture edges must render; a missing edge means the handle ids do not match a port' +
      ' (edges=' +
      renderedEdges +
      ', handles=' +
      renderedHandles +
      ', handleIds=' +
      JSON.stringify(handleIds) +
      ')',
  );
  const wrapper = page.locator('.react-flow__node[data-id="' + target + '"]');
  const node = wrapper.locator('strong');
  const transform = () =>
    node.evaluate((element) => element.closest('.react-flow__node').style.transform);
  const saveUrl = '/api/v1/ai/workflows/' + workflow.id;
  const saveRequests = [];
  const saved = () =>
    page.waitForResponse(
      (r) => r.request().method() === 'PATCH' && new URL(r.url()).pathname === saveUrl,
    );
  page.on('request', (request) => {
    if (request.method() === 'PATCH' && new URL(request.url()).pathname === saveUrl)
      saveRequests.push(request);
  });
  if (builtIn) {
    const before = await transform();
    await drag(page, node, 45);
    assert.equal(await transform(), before);
    assert.equal(saveRequests.length, 0);
    return;
  }
  for (const rate of [1, 4]) {
    await cpu.send('Emulation.setCPUThrottlingRate', { rate });
    await logLoad('ai rate=' + rate);
    for (let trial = 1; trial <= 3; trial++) {
      const before = await transform();
      const requestCount = saveRequests.length;
      const [response, sample] = await Promise.all([
        saved(),
        drag(page, node, trial % 2 ? -52 : 52, {
          beforeRelease: () => assert.equal(saveRequests.length, requestCount),
          cpu,
        }),
      ]);
      const after = await transform();
      assert.notEqual(before, after);
      assert.ok(sample.positionUpdatesPerSecond > 0);
      assert.equal(saveRequests.length, requestCount + 1);
      assert.equal(response.status(), 200, await response.text());
      const result = (await response.json()).data;
      const row = await db.aIWorkflow.findUniqueOrThrow({ where: { id: workflow.id } });
      assert.deepEqual(row.graphJson, result.graphJson);
      console.info('ai', JSON.stringify({ rate, trial, ...sample }));
      if (!measureOnly && rate === 1 && trial === 1) {
        await page.getByText(/已保存 · v/).waitFor();
        const [undoResponse] = await Promise.all([
          saved(),
          page.getByRole('button', { name: /^撤\s*销$/ }).click(),
        ]);
        assert.equal(undoResponse.status(), 200, await undoResponse.text());
        assert.equal(await transform(), before);
        await page.getByText(/已保存 · v/).waitFor();
        const [redoResponse] = await Promise.all([
          saved(),
          page.getByRole('button', { name: /^重\s*做$/ }).click(),
        ]);
        assert.equal(redoResponse.status(), 200, await redoResponse.text());
        assert.equal(await transform(), after);
        await page.reload();
        await node.waitFor();
        await page.waitForFunction(
          (value) =>
            document.querySelector('.react-flow__node[data-id="perf-53"]')?.style.transform ===
            value,
          after,
        );
      }
    }
  }
  await cpu.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  if (!measureOnly) {
    const before = await transform();
    await node.click();
    const [response] = await Promise.all([saved(), wrapper.press('ArrowRight')]);
    assert.equal(response.status(), 200, await response.text());
    assert.notEqual(await transform(), before);
  }
  console.info(
    'ai functional: drag, one save per gesture' +
      (measureOnly ? '' : ', undo, redo, reload, keyboard move'),
  );
}

const temp = await mkdtemp(join(tmpdir(), 'video-perf-'));
let browser;
let db;
try {
  const password = secret();
  await exec(
    'docker',
    [
      'run',
      '--rm',
      '-d',
      '--name',
      pg,
      '-e',
      'POSTGRES_PASSWORD',
      '-e',
      'POSTGRES_DB=video_perf',
      '-p',
      '127.0.0.1::5432',
      'postgres:16-alpine',
    ],
    { env: { ...process.env, POSTGRES_PASSWORD: password } },
  );
  await checked(() =>
    exec('docker', ['exec', pg, 'pg_isready', '-U', 'postgres', '-d', 'video_perf']).then(
      () => true,
    ),
  );
  const storageAccess = randomUUID();
  const storageSecret = secret();
  await exec(
    'docker',
    [
      'run',
      '--rm',
      '-d',
      '--name',
      s3,
      '-p',
      '127.0.0.1::8333',
      '-e',
      'AWS_ACCESS_KEY_ID',
      '-e',
      'AWS_SECRET_ACCESS_KEY',
      '-e',
      'S3_BUCKET',
      'chrislusf/seaweedfs:4.56',
      'mini',
      '-dir=/data',
      '-s3.allowedOrigins=' + origin,
    ],
    {
      env: {
        ...process.env,
        AWS_ACCESS_KEY_ID: storageAccess,
        AWS_SECRET_ACCESS_KEY: storageSecret,
        S3_BUCKET: bucket,
      },
    },
  );
  const endpoint = 'http://127.0.0.1:' + (await mappedPort(s3, 8333));
  await checked(() => ok(endpoint + '/healthz'));
  const databaseUrl =
    'postgresql://postgres:' +
    password +
    '@127.0.0.1:' +
    (await mappedPort(pg, 5432)) +
    '/video_perf';
  const demoPassword = secret();
  const env = {
    ...process.env,
    DATABASE_URL: databaseUrl,
    SEED_DEMO_PASSWORD: demoPassword,
    PATH: join(api, 'node_modules', '.bin') + delimiter + process.env.PATH,
    JWT_SECRET: secret(),
    JWT_REFRESH_SECRET: secret(),
    NODE_ENV: 'test',
    HOST: '127.0.0.1',
    PORT: '4601',
    CORS_ORIGIN: origin,
    LOG_LEVEL: 'warn',
    VITE_API_PROXY_TARGET: apiOrigin,
    AI_MOCK_ENGINE_ENABLED: 'true',
    STORAGE_ENDPOINT: endpoint,
    STORAGE_PUBLIC_ENDPOINT: endpoint,
    STORAGE_REGION: 'us-east-1',
    STORAGE_BUCKET: bucket,
    STORAGE_ACCESS_KEY_ID: storageAccess,
    STORAGE_SECRET_ACCESS_KEY: storageSecret,
    STORAGE_FORCE_PATH_STYLE: 'true',
  };
  for (const args of [
    ['migrate', 'deploy'],
    ['db', 'seed'],
  ]) {
    await exec(process.execPath, [prisma, ...args], { cwd: api, env, timeout: 90000 });
  }
  const { PrismaClient } = requireApi('@prisma/client');
  db = new PrismaClient({ datasourceUrl: databaseUrl });
  const project = await db.project.findUniqueOrThrow({ where: { code: 'PRJ-DEMO-001' } });
  if (checkEditor) {
    const media = join(temp, 'proxy.mp4');
    const assetKey = 'fixture/proxy.mp4';
    await exec(process.env.FFMPEG_PATH ?? 'ffmpeg', [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=1280x720:rate=30',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000',
      '-t',
      '16',
      '-c:v',
      'libx264',
      '-threads',
      '2',
      '-preset',
      'veryfast',
      '-g',
      '30',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-ac',
      '2',
      '-movflags',
      '+faststart',
      media,
    ]);
    const { AssetStorage } = await import('../apps/api/dist/shared/asset-storage.js');
    const storage = new AssetStorage({ ...env, STORAGE_FORCE_PATH_STYLE: true });
    try {
      await storage.uploadFile(assetKey, media, 'video/mp4');
    } finally {
      storage.close();
    }
    const asset = await db.asset.create({
      data: {
        name: '性能预检代理',
        originalName: 'proxy.mp4',
        mimeType: 'video/mp4',
        sizeBytes: 256n,
        type: 'VIDEO',
        status: 'READY',
        rightsType: 'OWNED',
        checksum: 'a'.repeat(64),
        durationMs: 16000,
        fps: 30,
        width: 1280,
        height: 720,
        audioChannels: 2,
        uploadedById: project.ownerId,
        departmentId: project.departmentId,
        storageKey: assetKey,
        proxyKey: assetKey,
      },
    });
    await db.projectAsset.create({
      data: {
        projectId: project.id,
        assetId: asset.id,
        selection: 'PICKED',
        addedById: project.ownerId,
      },
    });
  }
  await assertBuildIsCurrent();
  start(join(api, 'dist', 'server.js'), [], api, env);
  await checked(() => ok(apiOrigin + '/api/v1/health'));
  start(vite, ['preview', '--host', '127.0.0.1', '--port', '4617', '--strictPort'], web, env);
  await checked(() => ok(origin));

  const channel = process.env.PLAYWRIGHT_CHROMIUM_CHANNEL ?? 'chromium';
  try {
    browser = await chromium.launch({ channel });
  } catch (error) {
    // A missing browser is a setup problem, not a crash: say what to run.
    console.error(
      [
        '',
        '无法启动浏览器（channel: ' + channel + '）。',
        channel === 'chromium'
          ? '请先安装 Playwright 自带 Chromium：pnpm exec playwright install chromium'
          : '请确认系统已安装该浏览器，或改用 PLAYWRIGHT_CHROMIUM_CHANNEL=chromium。',
        '若本机已装 Chrome，可直接用系统浏览器：PLAYWRIGHT_CHROMIUM_CHANNEL=chrome node scripts/client-performance.mjs',
        '',
      ].join('\n'),
    );
    throw error;
  }
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  page.setDefaultTimeout(15000);
  await page.goto(origin + '/login');
  await page.getByLabel('账号').fill('demo_admin');
  await page.getByLabel('密码').fill(demoPassword);
  await page.locator('button[type=submit]').click();
  await page.waitForURL(origin + '/');
  const cpu = await page.context().newCDPSession(page);
  console.info('browser', browser.version(), JSON.stringify(page.viewportSize()));
  if (checkEditor) await editorProbe(page, project, cpu);
  if (!playbackOnly) {
    await cpu.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    const { mockNodes } = await import('../apps/api/dist/modules/ai/engine/mock.js');
    await aiProbe(page, db, project, cpu, mockNodes);
    if (!measureOnly) {
      await aiProbe(page, db, project, cpu, mockNodes, true);
      console.info('ai functional: built-in workflow is read-only');
    }
  }
} finally {
  await browser?.close();
  await db?.$disconnect();
  for (const child of children) child.kill();
  await Promise.all(
    [s3, pg].map((name) => exec('docker', ['stop', '--timeout', '3', name]).catch(() => {})),
  );
  await rm(temp, { recursive: true, force: true });
}
