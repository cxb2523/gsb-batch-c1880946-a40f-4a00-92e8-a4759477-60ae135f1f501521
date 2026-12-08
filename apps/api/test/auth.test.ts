import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { PrismaClient } from '@prisma/client';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import {
  currentUserSchema,
  errorEnvelopeSchema,
  sessionDtoSchema,
  successEnvelope,
  usersPageSchema,
} from '@video/contracts';
import { hash } from 'argon2';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { seedDatabase } from '../prisma/seed-data.js';
import { createApp } from '../src/app.js';
import { isolatedStorageConfig } from './storage-fixture.js';

const password = randomUUID();
const origin = 'http://localhost:5173';
const prismaCli = createRequire(import.meta.url).resolve('prisma/build/index.js');
const exec = promisify(execFile);
const cwd = fileURLToPath(new URL('../', import.meta.url));
let container: StartedPostgreSqlContainer | undefined;
let app: Awaited<ReturnType<typeof createApp>>;
let db: PrismaClient;

function auth(accessToken: string) {
  return { authorization: 'Bearer ' + accessToken };
}

function login(username: string, remoteAddress: string, value: string = password) {
  return app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    remoteAddress,
    payload: { username, password: value },
    headers: { 'user-agent': 'Auth integration', origin },
  });
}

function session(result: Awaited<ReturnType<typeof login>>) {
  expect(result.statusCode).toBe(200);
  const header = result.headers['set-cookie'];
  expect(typeof header).toBe('string');
  if (typeof header !== 'string') throw new Error('缺少会话 Cookie');
  const cookie = header.split(';')[0];
  if (!cookie) throw new Error('缺少会话 Cookie');
  expect(header).toMatch(/HttpOnly/i);
  expect(header).toMatch(/SameSite=Strict/i);
  expect(result.body).not.toContain('refreshToken');
  expect(result.body).not.toContain('passwordHash');
  return { ...successEnvelope(sessionDtoSchema).parse(result.json<unknown>()).data, cookie };
}

function code(result: Awaited<ReturnType<typeof login>>) {
  return errorEnvelopeSchema.parse(result.json<unknown>()).error.code;
}

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16-alpine')
    .withDatabase('video_auth_test')
    .withPassword(randomUUID())
    .withStartupTimeout(90000)
    .start();
  const databaseUrl = container.getConnectionUri();
  await exec(process.execPath, [prismaCli, 'migrate', 'deploy'], {
    cwd,
    env: { ...process.env, DATABASE_URL: databaseUrl },
    timeout: 90000,
  });
  db = new PrismaClient({ datasourceUrl: databaseUrl });
  await seedDatabase(db, password);
  app = await createApp(
    {
      ...isolatedStorageConfig(),
      DATABASE_URL: databaseUrl,
      LOG_LEVEL: 'silent',
      JWT_SECRET: randomUUID(),
      JWT_REFRESH_SECRET: randomUUID(),
      CORS_ORIGIN: origin,
      TRUST_PROXY_HOPS: 0,
    },
    db,
  );
}, 180000);

afterAll(async () => {
  try {
    if (app) await app.close();
    else await db?.$disconnect();
  } finally {
    await container?.stop();
  }
}, 30000);

describe('认证与权限 / PostgreSQL 16', () => {
  it('验证输入、匿名访问和 403，并轮换及吊销登录会话', async () => {
    const invalid = await login('', '198.51.100.10');
    expect(invalid.statusCode).toBe(400);
    expect(code(invalid)).toBe('VALIDATION_FAILED');
    expect(errorEnvelopeSchema.parse(invalid.json<unknown>()).error.details?.[0]?.field).toBe(
      'username',
    );
    expect((await app.inject('/api/v1/auth/me')).statusCode).toBe(401);
    const first = session(await login('demo_viewer', '198.51.100.10'));
    expect(
      (await app.inject({ url: '/api/v1/admin/users', headers: auth(first.accessToken) }))
        .statusCode,
    ).toBe(403);

    const refresh = (cookie: string) =>
      app.inject({ method: 'POST', url: '/api/v1/auth/refresh', headers: { cookie, origin } });
    const results = await Promise.all([refresh(first.cookie), refresh(first.cookie)]);
    expect(results.map(({ statusCode }) => statusCode).sort()).toEqual([200, 401]);
    const winner = results.find(({ statusCode }) => statusCode === 200);
    if (!winner) throw new Error('没有成功轮换的会话');
    const next = session(winner);
    expect(next.cookie).not.toBe(first.cookie);
    const me = await app.inject({ url: '/api/v1/auth/me', headers: auth(next.accessToken) });
    expect(me.statusCode).toBe(200);
    expect(successEnvelope(currentUserSchema).parse(me.json<unknown>()).data.username).toBe(
      'demo_viewer',
    );

    vi.setSystemTime(Date.now() + 16 * 60000);
    try {
      const expired = await app.inject({ url: '/api/v1/auth/me', headers: auth(next.accessToken) });
      expect(expired.statusCode).toBe(401);
      expect(code(expired)).toBe('TOKEN_EXPIRED');
    } finally {
      vi.useRealTimers();
    }
    const end = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      remoteAddress: '198.51.100.10',
      headers: { cookie: first.cookie, origin, 'user-agent': 'Auth integration' },
    });
    expect(end.statusCode).toBe(200);
    expect((await refresh(next.cookie)).statusCode).toBe(401);
    expect(
      (await app.inject({ url: '/api/v1/auth/me', headers: auth(next.accessToken) })).statusCode,
    ).toBe(401);
    const audits = await db.auditLog.findMany({
      where: { actorId: first.user.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(audits.map(({ action }) => action)).toEqual(['LOGIN_SUCCESS', 'LOGOUT']);
    expect(
      audits.every(
        ({ ip, userAgent }) => ip === '198.51.100.10' && userAgent === 'Auth integration',
      ),
    ).toBe(true);
  }, 20000);

  it('统一错误提示，并执行连续失败锁定和 IP 限流', async () => {
    const bad = await login('demo_colorist', '198.51.100.20', 'incorrect');
    const missing = await login('missing_user', '198.51.100.20', 'incorrect');
    expect(bad.statusCode).toBe(401);
    expect(missing.statusCode).toBe(401);
    expect(errorEnvelopeSchema.parse(bad.json<unknown>()).error.message).toBe(
      errorEnvelopeSchema.parse(missing.json<unknown>()).error.message,
    );
    for (let index = 0; index < 3; index++)
      expect((await login('demo_colorist', '198.51.100.20', 'incorrect')).statusCode).toBe(401);
    expect(code(await login('demo_colorist', '198.51.100.20', 'incorrect'))).toBe('ACCOUNT_LOCKED');
    expect(code(await login('demo_colorist', '198.51.100.21'))).toBe('ACCOUNT_LOCKED');
    vi.setSystemTime(Date.now() + 16 * 60000);
    try {
      expect((await login('demo_colorist', '198.51.100.22')).statusCode).toBe(200);
    } finally {
      vi.useRealTimers();
    }
    for (let index = 0; index < 10; index++)
      expect((await login('missing_' + index, '198.51.100.30', 'incorrect')).statusCode).toBe(401);
    expect(code(await login('demo_producer', '198.51.100.30'))).toBe('RATE_LIMITED');
    expect(
      await db.auditLog.count({ where: { action: 'LOGIN_FAILURE', ip: '198.51.100.30' } }),
    ).toBe(11);
  }, 20000);

  it('自动注入部门范围，授权变更立即生效并写入审计', async () => {
    const admin = session(await login('demo_admin', '198.51.100.40'));
    const headers = auth(admin.accessToken);
    const demo = await db.department.findUniqueOrThrow({ where: { code: 'DEMO' } });
    const otherId = randomUUID();
    const childId = randomUUID();
    const other = await db.department.create({
      data: { id: otherId, code: 'OTHER', name: '其他部门', path: '/' + otherId + '/', level: 0 },
    });
    const child = await db.department.create({
      data: {
        id: childId,
        code: 'CHILD',
        name: '子部门',
        path: demo.path + childId + '/',
        level: 1,
        parentId: demo.id,
      },
    });
    const passwordHash = await hash(password);
    const outside = await db.user.create({
      data: {
        username: 'outside',
        displayName: '其他部门用户',
        departmentId: other.id,
        passwordHash,
      },
    });
    await db.user.create({
      data: {
        username: 'child_user',
        displayName: '子部门用户',
        departmentId: child.id,
        passwordHash,
      },
    });
    const delegated = await db.role.create({ data: { code: 'delegated', name: '委派身份管理' } });
    const list = await app.inject({ url: '/api/v1/admin/users?departmentId=' + other.id, headers });
    expect(successEnvelope(usersPageSchema).parse(list.json<unknown>()).data.total).toBe(1);

    const grant = await app.inject({
      method: 'PUT',
      url: '/api/v1/admin/roles/' + delegated.id + '/permissions',
      headers,
      payload: { permissions: ['user:read', 'user:write'] },
    });
    expect(grant.statusCode).toBe(200);
    const viewer = await db.user.findFirstOrThrow({ where: { username: 'demo_editor' } });
    const assign = (userId: string, roleIds: string[], requestHeaders: ReturnType<typeof auth>) =>
      app.inject({
        method: 'PUT',
        url: '/api/v1/admin/users/' + userId + '/roles',
        headers: requestHeaders,
        payload: { roleIds },
      });
    expect((await assign(viewer.id, [delegated.id], headers)).statusCode).toBe(200);
    const scopedUser = session(await login('demo_editor', '198.51.100.41'));
    const scoped = auth(scopedUser.accessToken);
    const read = await app.inject({ url: '/api/v1/admin/users?pageSize=100', headers: scoped });
    const names = successEnvelope(usersPageSchema)
      .parse(read.json<unknown>())
      .data.items.map(({ username }) => username);
    expect(names).toContain('child_user');
    expect(names).not.toContain('outside');
    const filtered = await app.inject({
      url: '/api/v1/admin/users?departmentId=' + other.id,
      headers: scoped,
    });
    expect(successEnvelope(usersPageSchema).parse(filtered.json<unknown>()).data.total).toBe(0);
    expect((await assign(outside.id, [delegated.id], scoped)).statusCode).toBe(404);
    const adminRole = await db.role.findUniqueOrThrow({ where: { code: 'admin' } });
    expect((await assign(viewer.id, [adminRole.id], scoped)).statusCode).toBe(403);
    expect((await assign(admin.user.id, [delegated.id], headers)).statusCode).toBe(409);
    const revoke = await app.inject({
      method: 'PUT',
      url: '/api/v1/admin/roles/' + delegated.id + '/permissions',
      headers,
      payload: { permissions: [] },
    });
    expect(revoke.statusCode).toBe(200);
    expect((await app.inject({ url: '/api/v1/admin/users', headers: scoped })).statusCode).toBe(
      403,
    );
    expect(
      await db.auditLog.count({
        where: {
          actorId: admin.user.id,
          action: { in: ['USER_ROLES_UPDATED', 'ROLE_PERMISSIONS_UPDATED'] },
        },
      }),
    ).toBe(3);
  }, 20000);
});
