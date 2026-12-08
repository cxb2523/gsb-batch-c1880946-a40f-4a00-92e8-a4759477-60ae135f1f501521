import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { PrismaClient } from '@prisma/client';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import {
  type DepartmentInput,
  type MoveDepartment,
  departmentDtoSchema,
  departmentListSchema,
  errorEnvelopeSchema,
  sessionDtoSchema,
  successEnvelope,
  usersPageSchema,
} from '@video/contracts';
import { hash } from 'argon2';
import { decodeJwt } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { seedDatabase } from '../prisma/seed-data.js';
import { createApp } from '../src/app.js';
import { visibleAssets } from '../src/shared/visibility.js';
import { isolatedStorageConfig } from './storage-fixture.js';

const cli = createRequire(import.meta.url).resolve('prisma/build/index.js');
const execute = promisify(execFile);
const cwd = fileURLToPath(new URL('../', import.meta.url));
const password = randomUUID();
const departmentUrl = '/api/v1/admin/departments';
const departmentResponse = successEnvelope(departmentDtoSchema);
let container: StartedPostgreSqlContainer | undefined;
let app: Awaited<ReturnType<typeof createApp>>;
let db: PrismaClient;
let adminHeaders: { authorization: string };

async function login(username: string) {
  const result = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { username, password },
  });
  expect(result.statusCode).toBe(200);
  const { data } = successEnvelope(sessionDtoSchema).parse(result.json<unknown>());
  return { ...data, headers: { authorization: 'Bearer ' + data.accessToken } };
}

async function create(input: DepartmentInput) {
  const result = await app.inject({
    method: 'POST',
    url: departmentUrl,
    payload: input,
    headers: adminHeaders,
  });
  expect(result.statusCode, result.body).toBe(201);
  return departmentResponse.parse(result.json<unknown>()).data;
}

function move(id: string, input: MoveDepartment) {
  return app.inject({
    method: 'PUT',
    url: departmentUrl + '/' + id + '/position',
    payload: input,
    headers: adminHeaders,
  });
}

function remove(id: string) {
  return app.inject({ method: 'DELETE', url: departmentUrl + '/' + id, headers: adminHeaders });
}

function assign(userId: string, departmentId: string, headers = adminHeaders) {
  return app.inject({
    method: 'PUT',
    url: '/api/v1/admin/users/' + userId + '/department',
    payload: { departmentId },
    headers,
  });
}

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16-alpine')
    .withDatabase('video_department_test')
    .withPassword(randomUUID())
    .withStartupTimeout(90000)
    .start();
  const databaseUrl = container.getConnectionUri();
  await execute(process.execPath, [cli, 'migrate', 'deploy'], {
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
      CORS_ORIGIN: 'http://localhost:5173',
      TRUST_PROXY_HOPS: 0,
    },
    db,
  );
  const admin = await login('demo_admin');
  expect(decodeJwt(admin.accessToken)).not.toHaveProperty('permissions');
  adminHeaders = admin.headers;
}, 180000);

afterAll(async () => {
  try {
    if (app) await app.close();
    else await db?.$disconnect();
  } finally {
    await container?.stop();
  }
}, 30000);

describe('组织架构 / PostgreSQL 16', () => {
  it('从现有模型创建和编辑部门，保护下属部门、在职用户和最后一位可用管理员', async () => {
    const demo = await db.department.findUniqueOrThrow({ where: { code: 'DEMO' } });
    const leader = await db.user.findFirstOrThrow({ where: { username: 'demo_viewer' } });
    const parent = await create({ code: 'ORG_CREATE', name: '测试总部', leaderId: leader.id });
    const child = await create({ code: 'ORG_CHILD', name: '测试子部', parentId: parent.id });
    expect(parent).toMatchObject({
      path: '/' + parent.id + '/',
      leaderId: leader.id,
      leaderName: leader.displayName,
    });
    expect(child).toMatchObject({ level: 1, path: parent.path + child.id + '/' });
    const duplicate = await app.inject({
      method: 'POST',
      url: departmentUrl,
      headers: adminHeaders,
      payload: { code: child.code, name: '重复编码' },
    });
    expect(duplicate.statusCode).toBe(409);
    for (const [id, reason] of [
      [parent.id, '下属部门'],
      [demo.id, '在职用户'],
    ] as const) {
      const failure = await remove(id);
      const { error } = errorEnvelopeSchema.parse(failure.json<unknown>());
      expect(failure.statusCode).toBe(409);
      expect(error.code).toBe('DEPARTMENT_NOT_EMPTY');
      expect(error.message).toContain(reason);
    }

    const cannotDisable = await app.inject({
      method: 'PATCH',
      url: departmentUrl + '/' + demo.id,
      headers: adminHeaders,
      payload: { enabled: false },
    });
    expect(cannotDisable.statusCode).toBe(409);
    const update = await app.inject({
      method: 'PATCH',
      url: departmentUrl + '/' + child.id,
      headers: adminHeaders,
      payload: { name: '更名后的部门', enabled: false },
    });
    expect(update.statusCode).toBe(200);
    expect(departmentResponse.parse(update.json<unknown>()).data).toMatchObject({
      name: '更名后的部门',
      enabled: false,
    });
    expect((await assign(leader.id, child.id)).statusCode).toBe(409);
    expect((await remove(child.id)).statusCode).toBe(200);
    expect(await db.department.count({ where: { id: child.id, deletedAt: { not: null } } })).toBe(
      1,
    );
    expect((await remove(parent.id)).statusCode).toBe(200);
    expect(
      (await app.inject({ url: departmentUrl + '/' + parent.id, headers: adminHeaders }))
        .statusCode,
    ).toBe(404);
    expect(
      await db.auditLog.count({ where: { action: 'DEPARTMENT_DELETED', targetId: parent.id } }),
    ).toBe(1);
  });

  it('按位置移动整棵子树并重排同级，回绝自移动和环路', async () => {
    const origin = await create({ code: 'ORG_ORIGIN', name: '来源' });
    const target = await create({ code: 'ORG_TARGET', name: '目标' });
    const branch = await create({ code: 'ORG_BRANCH', name: '分支', parentId: origin.id });
    const leaf = await create({ code: 'ORG_LEAF', name: '叶子', parentId: branch.id });
    const peer = await create({ code: 'ORG_PEER', name: '同级', parentId: target.id });
    for (const parentId of [branch.id, leaf.id]) {
      const blocked = await move(branch.id, { parentId, order: 0 });
      expect(blocked.statusCode).toBe(409);
      expect(errorEnvelopeSchema.parse(blocked.json<unknown>()).error.code).toBe(
        'DEPARTMENT_CYCLE',
      );
    }
    expect(
      await db.department.findUnique({ where: { id: leaf.id }, select: { path: true } }),
    ).toEqual({ path: leaf.path });
    const moved = await move(branch.id, { parentId: target.id, order: 0 });
    expect(moved.statusCode, moved.body).toBe(200);
    const branchPath = target.path + branch.id + '/';
    expect(departmentResponse.parse(moved.json<unknown>()).data).toMatchObject({
      path: branchPath,
      level: 1,
      parentId: target.id,
      order: 0,
    });
    expect(
      await db.department.findUnique({
        where: { id: leaf.id },
        select: { path: true, level: true },
      }),
    ).toEqual({ path: branchPath + leaf.id + '/', level: 2 });
    expect((await move(branch.id, { parentId: target.id, order: 1 })).statusCode).toBe(200);
    const siblings = await db.department.findMany({
      where: { parentId: target.id },
      orderBy: { order: 'asc' },
      select: { id: true, order: true },
    });
    expect(siblings).toEqual([
      { id: peer.id, order: 0 },
      { id: branch.id, order: 1 },
    ]);

    const results = await Promise.all([
      move(origin.id, { parentId: target.id, order: 0 }),
      move(target.id, { parentId: origin.id, order: 0 }),
    ]);
    expect(results.map(({ statusCode }) => statusCode).sort()).toEqual([200, 409]);
    const roots = await db.department.findMany({ where: { id: { in: [origin.id, target.id] } } });
    const top = roots.find((row) => row.parentId === null);
    const below = roots.find((row) => row.parentId !== null);
    if (!top || !below) throw new Error('并发移动后应保留一棵无环的树');
    expect(below.parentId).toBe(top.id);
    expect(below.path).toBe(top.path + below.id + '/');
  });

  it('按最新部门上下文自动隔离部门、用户和素材，并拦截跨范围写入', async () => {
    const root = await create({ code: 'ORG_SCOPE', name: '管辖区' });
    const left = await create({ code: 'ORG_SCOPE_L', name: '本部门', parentId: root.id });
    const child = await create({ code: 'ORG_SCOPE_C', name: '下属部门', parentId: left.id });
    const right = await create({ code: 'ORG_SCOPE_R', name: '兄弟部门', parentId: root.id });
    const passwordHash = await hash(password);
    const permissions = await db.permission.findMany({
      where: {
        code: {
          in: [
            'department:read',
            'department:write',
            'department:delete',
            'user:read',
            'user:write',
          ],
        },
      },
    });
    const scoped = await db.role.create({
      data: {
        code: 'org_operator',
        name: '部门维护员',
        permissions: { create: permissions.map(({ id }) => ({ permissionId: id })) },
      },
    });
    const operator = await db.user.create({
      data: {
        username: 'org_operator',
        displayName: '维护员',
        departmentId: left.id,
        passwordHash,
        roles: { create: { roleId: scoped.id } },
      },
    });
    const peer = await db.user.create({
      data: {
        username: 'org_peer',
        displayName: '兄弟部门员工',
        departmentId: right.id,
        passwordHash,
      },
    });
    const auth = await login(operator.username);
    const visible = await app.inject({ url: departmentUrl, headers: auth.headers });
    const entries = successEnvelope(departmentListSchema).parse(visible.json<unknown>()).data;
    expect(entries.map(({ id }) => id).sort()).toEqual([left.id, child.id].sort());
    expect(entries.find(({ id }) => id === left.id)).toMatchObject({
      parentId: null,
      path: '/' + left.id + '/',
      level: 0,
    });
    expect(
      (await app.inject({ url: departmentUrl + '/' + right.id, headers: auth.headers })).statusCode,
    ).toBe(404);
    expect(
      (
        await app.inject({
          method: 'PUT',
          url: departmentUrl + '/' + child.id + '/position',
          headers: auth.headers,
          payload: { parentId: right.id, order: 0 },
        })
      ).statusCode,
    ).toBe(404);
    expect((await assign(peer.id, child.id, auth.headers)).statusCode).toBe(404);
    expect(
      (
        await app.inject({
          url: '/api/v1/admin/users?departmentId=' + right.id,
          headers: auth.headers,
        })
      ).json<unknown>(),
    ).toMatchObject({ data: { total: 0 } });

    for (const asset of [
      { name: 'private-child', departmentId: child.id, uploadedById: peer.id, isPublic: false },
      { name: 'private-sibling', departmentId: right.id, uploadedById: peer.id, isPublic: false },
      { name: 'public-sibling', departmentId: right.id, uploadedById: peer.id, isPublic: true },
      { name: 'owned-sibling', departmentId: right.id, uploadedById: operator.id, isPublic: false },
    ]) {
      await db.asset.create({
        data: {
          ...asset,
          type: 'VIDEO',
          storageKey: asset.name,
          originalName: asset.name + '.mp4',
          sizeBytes: 1n,
          mimeType: 'video/mp4',
          checksum: 'a'.repeat(64),
        },
      });
    }
    const assets = await db.asset.findMany({
      where: visibleAssets({
        user: auth.user,
        departmentPath: left.path,
        admin: false,
        companyWide: false,
      }),
      orderBy: { name: 'asc' },
      select: { name: true },
    });
    expect(assets.map(({ name }) => name)).toEqual([
      'owned-sibling',
      'private-child',
      'public-sibling',
    ]);
    const publicAssets = await db.asset.findMany({
      where: {
        AND: [
          visibleAssets({
            user: auth.user,
            departmentPath: left.path,
            admin: false,
            companyWide: false,
          }),
          { isPublic: true },
        ],
      },
      select: { name: true },
    });
    expect(publicAssets).toEqual([{ name: 'public-sibling' }]);

    for (const username of ['demo_legal', 'demo_publisher']) {
      const employee = await db.user.findFirstOrThrow({ where: { username } });
      await db.userRole.create({ data: { userId: employee.id, roleId: scoped.id } });
      const elevated = await login(username);
      const companyList = await app.inject({ url: departmentUrl, headers: elevated.headers });
      expect(successEnvelope(departmentListSchema).parse(companyList.json<unknown>()).data).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: right.id })]),
      );
    }

    expect((await assign(operator.id, right.id)).statusCode).toBe(200);
    const oldToken = await app.inject({ url: '/api/v1/admin/users', headers: auth.headers });
    const users = successEnvelope(usersPageSchema).parse(oldToken.json<unknown>()).data.items;
    expect(users.map(({ username }) => username).sort()).toEqual(['org_operator', 'org_peer']);
    expect(
      await db.auditLog.count({
        where: { action: 'USER_DEPARTMENT_UPDATED', targetId: operator.id },
      }),
    ).toBe(1);
    const viewer = await login('demo_viewer');
    expect((await app.inject({ url: departmentUrl, headers: viewer.headers })).statusCode).toBe(
      403,
    );
  });
});
