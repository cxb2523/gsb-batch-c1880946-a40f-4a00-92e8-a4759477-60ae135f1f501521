import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { type Asset, PrismaClient } from '@prisma/client';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import {
  affectedAssetsSchema,
  editorAssetsPageSchema,
  editorLockDtoSchema,
  editorRenderResultSchema,
  errorEnvelopeSchema,
  projectAssetPreviewSchema,
  projectAssetsPageSchema,
  projectBinsSchema,
  projectDtoSchema,
  projectsPageSchema,
  saveTimelineResultSchema,
  sessionDtoSchema,
  sortProgressDtoSchema,
  successEnvelope,
  timelineDtoSchema,
  timelineSchema,
  timelineSnapshotListSchema,
  versionDtoSchema,
} from '@video/contracts';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { seedDatabase } from '../prisma/seed-data.js';
import { createApp } from '../src/app.js';
import { assertPickedTimelineAssets } from '../src/modules/projects/picked-assets.js';
import type { Principal } from '../src/modules/auth/identity.js';
import { isolatedStorageConfig } from './storage-fixture.js';

const execute = promisify(execFile);
const cli = createRequire(import.meta.url).resolve('prisma/build/index.js');
const cwd = fileURLToPath(new URL('../', import.meta.url));
const password = randomUUID();
const endpoint = '/api/v1/projects';
let db: PrismaClient;
let container: StartedPostgreSqlContainer | undefined;
let app: Awaited<ReturnType<typeof createApp>>;
let editor: Awaited<ReturnType<typeof login>>;
let producer: Awaited<ReturnType<typeof login>>;
let admin: Awaited<ReturnType<typeof login>>;
let viewer: Awaited<ReturnType<typeof login>>;
let peerId: string;

async function login(role: string) {
  const result = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { username: 'demo_' + role, password },
  });
  expect(result.statusCode).toBe(200);
  const { data } = successEnvelope(sessionDtoSchema).parse(result.json<unknown>());
  return { user: data.user, headers: { authorization: 'Bearer ' + data.accessToken } };
}

async function createProject(name: string) {
  const result = await app.inject({
    method: 'POST',
    url: endpoint,
    headers: producer.headers,
    payload: {
      name,
      type: 'OTHER',
      departmentId: producer.user.departmentId,
      ownerId: producer.user.id,
    },
  });
  expect(result.statusCode, result.body).toBe(201);
  return successEnvelope(projectDtoSchema).parse(result.json<unknown>()).data;
}

function createAsset(
  name: string,
  overrides: Partial<Pick<Asset, 'departmentId' | 'uploadedById' | 'isPublic' | 'status'>> = {},
) {
  return db.asset.create({
    data: {
      name,
      storageKey: 'source/' + randomUUID(),
      originalName: name + '.mp4',
      mimeType: 'video/mp4',
      rightsType: 'OWNED',
      status: 'READY',
      type: 'VIDEO',
      sizeBytes: 16n,
      checksum: 'a'.repeat(64),
      tags: ['机位 A'],
      thumbnailKey: 'thumb/' + randomUUID(),
      proxyKey: 'proxy/' + randomUUID(),
      departmentId: producer.user.departmentId,
      uploadedById: producer.user.id,
      ...overrides,
    },
  });
}

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16-alpine')
    .withDatabase('video_sorting_test')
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
  app = await createApp({
    ...isolatedStorageConfig(),
    DATABASE_URL: databaseUrl,
    LOG_LEVEL: 'silent',
    JWT_SECRET: randomUUID(),
    JWT_REFRESH_SECRET: randomUUID(),
    CORS_ORIGIN: 'http://localhost:5173',
    TRUST_PROXY_HOPS: 0,
  });
  [producer, admin, viewer] = await Promise.all([
    login('producer'),
    login('admin'),
    login('viewer'),
  ]);
  const base = await db.department.findUniqueOrThrow({ where: { id: producer.user.departmentId } });
  peerId = randomUUID();
  await db.department.create({
    data: {
      id: peerId,
      name: '分拣测试兄弟部门',
      code: 'SORT-PEER',
      parentId: base.parentId,
      path: base.path.slice(0, -(base.id.length + 1)) + peerId + '/',
      level: base.level,
    },
  });
  editor = await login('editor');
}, 120000);

afterAll(async () => {
  await app?.close();
  await db?.$disconnect();
  await container?.stop();
});

it('saves the picked timeline, rejects stale writes, records snapshots, and queues rendering', async () => {
  const project = await createProject('在线剪辑集成验证');
  const [ready, unpicked] = await Promise.all([
    createAsset('可剪辑视频'),
    createAsset('未精选视频'),
  ]);
  await db.asset.updateMany({
    where: { id: { in: [ready.id, unpicked.id] } },
    data: { durationMs: 3000, audioChannels: 2 },
  });
  await db.projectAsset.createMany({
    data: [
      { projectId: project.id, assetId: ready.id, selection: 'PICKED', addedById: editor.user.id },
      {
        projectId: project.id,
        assetId: unpicked.id,
        selection: 'UNMARKED',
        addedById: editor.user.id,
      },
    ],
  });
  const created = await app.inject({
    method: 'POST',
    url: `${endpoint}/${project.id}/versions`,
    headers: producer.headers,
    payload: { title: '粗剪验收' },
  });
  expect(created.statusCode, created.body).toBe(201);
  const version = successEnvelope(versionDtoSchema).parse(created.json<unknown>()).data;
  const base = `/api/v1/versions/${version.id}`;
  const get = (suffix: string, headers = editor.headers) =>
    app.inject({ url: base + suffix, headers });
  const post = (suffix: string, headers = editor.headers, payload?: object) =>
    app.inject({ method: 'POST', url: base + suffix, headers, payload });
  const put = (timeline: unknown, updatedAt: string, headers = editor.headers) =>
    app.inject({
      method: 'PUT',
      url: base + '/timeline',
      headers,
      payload: { timeline, updatedAt },
    });
  const picked = await get('/picked-assets?pageSize=80');
  expect(
    successEnvelope(editorAssetsPageSchema)
      .parse(picked.json<unknown>())
      .data.items.map((asset) => asset.id),
  ).toEqual([ready.id]);
  const hold = await post('/editor/lock');
  const second = await post('/editor/lock', producer.headers);
  expect(successEnvelope(editorLockDtoSchema).parse(hold.json<unknown>()).data.userId).toBe(
    editor.user.id,
  );
  expect(successEnvelope(editorLockDtoSchema).parse(second.json<unknown>()).data.userId).toBe(
    editor.user.id,
  );
  const observed = await get('/editor/lock', viewer.headers);
  expect(
    successEnvelope(editorLockDtoSchema.nullable()).parse(observed.json<unknown>()).data,
  ).toMatchObject({ userId: editor.user.id, displayName: editor.user.displayName });
  const makeTimeline = (assetId: string, effects: unknown[] = []) =>
    timelineSchema.parse({
      version: 1,
      durationMs: 3000,
      fps: 30,
      width: 240,
      height: 135,
      tracks: [
        {
          id: 'v0',
          order: 0,
          type: 'video',
          clips: [
            {
              ref: 'clip-stable',
              assetId,
              sourceInMs: 0,
              sourceOutMs: 3000,
              timelineStartMs: 0,
              effects,
              keyframes: {
                volume: [
                  { tMs: 0, v: 0.25 },
                  { tMs: 3000, v: 1 },
                ],
              },
            },
          ],
        },
      ],
    });
  const draft = makeTimeline(ready.id);
  expect((await put(draft, version.updatedAt, viewer.headers)).statusCode).toBe(403);
  const rejected = await put(makeTimeline(unpicked.id), version.updatedAt);
  expect(rejected.statusCode).toBe(409);
  expect(errorEnvelopeSchema.parse(rejected.json<unknown>()).error.code).toBe(
    'STAGE_REQUIREMENTS_NOT_MET',
  );
  const unavailable = await put(
    makeTimeline(ready.id, [{ type: 'sepia', params: { amount: 0.5 } }]),
    version.updatedAt,
  );
  expect(unavailable.statusCode).toBe(422);
  expect(errorEnvelopeSchema.parse(unavailable.json<unknown>()).error.code).toBe(
    'EFFECT_NOT_IMPLEMENTED',
  );
  const saved = await put(draft, version.updatedAt, producer.headers);
  expect(saved.statusCode, saved.body).toBe(200);
  const result = successEnvelope(saveTimelineResultSchema).parse(saved.json<unknown>()).data;
  const loaded = await get('/timeline');
  expect(successEnvelope(timelineDtoSchema).parse(loaded.json<unknown>()).data.timeline).toEqual(
    draft,
  );
  const stale = await put(draft, version.updatedAt);
  expect(errorEnvelopeSchema.parse(stale.json<unknown>()).error.code).toBe('TIMELINE_CONFLICT');
  const empty = await put(version.timeline, result.updatedAt);
  const next = successEnvelope(saveTimelineResultSchema).parse(empty.json<unknown>()).data;
  const rollback = await post(`/snapshots/${result.snapshotId}/rollback`, editor.headers, {
    updatedAt: next.updatedAt,
  });
  expect(rollback.statusCode, rollback.body).toBe(200);
  expect(
    successEnvelope(timelineDtoSchema).parse((await get('/timeline')).json<unknown>()).data
      .timeline,
  ).toEqual(draft);
  const history = await get('/snapshots');
  expect(
    successEnvelope(timelineSnapshotListSchema).parse(history.json<unknown>()).data,
  ).toHaveLength(3);
  const [queued, again] = await Promise.all([post('/export-master'), post('/export-master')]);
  expect(queued.statusCode, queued.body).toBe(202);
  expect(again.statusCode, again.body).toBe(202);
  const job = (response: typeof queued) =>
    successEnvelope(editorRenderResultSchema).parse(response.json<unknown>()).data;
  expect(job(queued)).toMatchObject({ status: 'QUEUED', kind: 'export', url: null });
  expect(job(queued).id).toEqual(job(again).id);
  await db.videoVersion.update({ where: { id: version.id }, data: { status: 'APPROVED' } });
  expect(
    errorEnvelopeSchema.parse((await put(draft, result.updatedAt)).json<unknown>()).error.code,
  ).toBe('VERSION_LOCKED');
});

it('并发建项目，重复加入幂等，项目间分拣结果独立，批量变更和审计原子写入', async () => {
  const [one, two, first, second] = await Promise.all([
    createProject('测试项目一'),
    createProject('测试项目二'),
    createAsset('第一条素材'),
    createAsset('第二条素材'),
  ]);
  expect(one.code).toMatch(/^PRJ-\d{8}-\d{3,}$/);
  expect(two.code).not.toBe(one.code);
  const a = `${endpoint}/${one.id}`;
  const b = `${endpoint}/${two.id}`;
  const register = (url: string, assetIds: string[]) =>
    app.inject({
      method: 'POST',
      url: url + '/assets',
      headers: editor.headers,
      payload: { assetIds },
    });
  const add = await Promise.all([
    register(a, [first.id, second.id]),
    register(a, [first.id, second.id]),
    register(b, [first.id]),
  ]);
  expect(add.map((result) => result.statusCode)).toEqual([200, 200, 200]);
  const counts = add.map(
    (result) => successEnvelope(affectedAssetsSchema).parse(result.json<unknown>()).data.affected,
  );
  expect(counts.slice(0, 2).sort()).toEqual([0, 2]);
  expect(counts[2]).toBe(1);
  const batch = (url: string, items: unknown[]) =>
    app.inject({
      method: 'POST',
      url: url + '/assets/batch-update',
      headers: editor.headers,
      payload: { items },
    });
  const retry = {
    assetId: first.id,
    selection: 'PICKED',
    rating: 4,
    bin: 'A 机位',
    note: '主体画面',
  };
  const invalid = await batch(a, [retry, { assetId: randomUUID(), selection: 'PICKED' }]);
  expect(invalid.statusCode).toBe(404);
  expect(await db.projectAsset.count({ where: { projectId: one.id, selection: 'UNMARKED' } })).toBe(
    2,
  );
  expect((await batch(a, [retry, retry])).statusCode).toBe(400);
  expect((await batch(a, [{ assetId: first.id }])).statusCode).toBe(400);
  expect(
    (await batch(a, [retry, { assetId: second.id, selection: 'REJECTED', bin: 'A 机位' }]))
      .statusCode,
  ).toBe(200);
  expect((await batch(b, [{ assetId: first.id, selection: 'REJECTED' }])).statusCode).toBe(200);
  const repeat = await batch(a, [retry]);
  expect(successEnvelope(affectedAssetsSchema).parse(repeat.json<unknown>()).data.affected).toBe(0);

  const result = await app.inject({
    url: `${a}/assets?selection=PICKED&bin=${encodeURIComponent('A 机位')}&tag=${encodeURIComponent('机位 A')}&rating=4`,
    headers: editor.headers,
  });
  const page = successEnvelope(projectAssetsPageSchema).parse(result.json<unknown>()).data;
  expect(page.total).toBe(1);
  expect(page.items[0]).toMatchObject({
    assetId: first.id,
    selection: 'PICKED',
    note: '主体画面',
    asset: { name: '第一条素材' },
  });
  expect(page.items[0]?.asset.thumbnailUrl).toContain('X-Amz-Signature=');
  const progress = await app.inject({ url: a + '/sort-progress', headers: editor.headers });
  expect(successEnvelope(sortProgressDtoSchema).parse(progress.json<unknown>()).data).toEqual({
    total: 2,
    picked: 1,
    rejected: 1,
    marked: 2,
  });
  const bins = await app.inject({ url: a + '/bins', headers: editor.headers });
  expect(successEnvelope(projectBinsSchema).parse(bins.json<unknown>()).data).toEqual([
    { bin: 'A 机位', count: 2 },
  ]);
  const preview = await app.inject({
    url: `${a}/assets/${first.id}/preview`,
    headers: editor.headers,
  });
  expect(
    successEnvelope(projectAssetPreviewSchema).parse(preview.json<unknown>()).data.proxyUrl,
  ).toContain('X-Amz-Signature=');
  expect(
    await db.asset.findMany({
      where: { id: { in: [first.id, second.id] } },
      select: { status: true },
    }),
  ).toEqual([{ status: 'READY' }, { status: 'READY' }]);
  const records = await db.auditLog.findMany({
    where: { actorId: editor.user.id, action: 'PROJECT_ASSET_SORTED' },
  });
  expect(records).toHaveLength(3);
  const firstEntry = await db.projectAsset.findUniqueOrThrow({
    where: { projectId_assetId: { projectId: one.id, assetId: first.id } },
  });
  const change = records.find((record) => record.targetId === firstEntry.id);
  expect(change?.before).toMatchObject({
    projectId: one.id,
    assetId: first.id,
    selection: 'UNMARKED',
  });
  expect(change?.after).toMatchObject({
    projectId: one.id,
    assetId: first.id,
    selection: 'PICKED',
    rating: 4,
  });

  const principal: Principal = {
    user: editor.user,
    companyWide: false,
    admin: false,
    departmentPath: (
      await db.department.findUniqueOrThrow({ where: { id: editor.user.departmentId } })
    ).path,
  };
  const timeline = timelineSchema.parse({
    version: 1,
    durationMs: 1000,
    fps: 25,
    width: 1920,
    height: 1080,
    tracks: [
      {
        type: 'video',
        id: 'video',
        order: 0,
        clips: [
          {
            ref: 'clip-1',
            assetId: first.id,
            sourceInMs: 0,
            sourceOutMs: 1000,
            timelineStartMs: 0,
          },
        ],
      },
    ],
  });
  await expect(
    db.$transaction((tx) => assertPickedTimelineAssets(tx, principal, one.id, timeline)),
  ).resolves.toBeUndefined();
  await expect(
    db.$transaction((tx) => assertPickedTimelineAssets(tx, principal, two.id, timeline)),
  ).rejects.toMatchObject({ statusCode: 409, code: 'STAGE_REQUIREMENTS_NOT_MET' });

  const remove = await app.inject({
    method: 'DELETE',
    url: `${a}/assets/${first.id}`,
    headers: editor.headers,
  });
  expect(remove.statusCode).toBe(200);
  expect(
    await db.projectAsset.count({
      where: { assetId: first.id, projectId: { in: [one.id, two.id] } },
    }),
  ).toBe(1);
  expect(
    await db.auditLog.count({
      where: { action: 'PROJECT_ASSET_REMOVED', actorId: editor.user.id },
    }),
  ).toBe(1);
});

it('项目与素材分别隔离，公开素材不暴露其他部门项目，归档项目拒绝修改', async () => {
  const project = await createProject('本部门分拣');
  const foreign = await db.project.create({
    data: {
      code: 'SORT-PEER',
      name: '兄弟部门分拣',
      type: 'OTHER',
      ownerId: admin.user.id,
      departmentId: peerId,
    },
  });
  const publicAsset = await createAsset('公共素材', {
    departmentId: peerId,
    uploadedById: admin.user.id,
    isPublic: true,
  });
  const privateAsset = await createAsset('私有素材', {
    departmentId: peerId,
    uploadedById: admin.user.id,
  });
  const pending = await createAsset('处理中素材', { status: 'PROCESSING' });
  const read = (url: string) => app.inject({ url, headers: editor.headers });
  const add = (projectId: string, assetIds: string[], headers = editor.headers) =>
    app.inject({
      method: 'POST',
      url: `${endpoint}/${projectId}/assets`,
      headers,
      payload: { assetIds },
    });
  const forbidden = await add(project.id, [publicAsset.id], viewer.headers);
  expect(forbidden.statusCode).toBe(403);
  const foreignRead = await read(`${endpoint}/${foreign.id}/sort-progress`);
  expect(foreignRead.statusCode).toBe(404);
  expect(errorEnvelopeSchema.parse(foreignRead.json<unknown>()).error.code).toBe(
    'PROJECT_NOT_FOUND',
  );
  expect((await add(project.id, [publicAsset.id, privateAsset.id])).statusCode).toBe(404);
  expect((await add(project.id, [pending.id])).statusCode).toBe(404);
  expect(await db.projectAsset.count({ where: { projectId: project.id } })).toBe(0);
  expect((await add(project.id, [publicAsset.id])).statusCode).toBe(200);
  expect((await add(project.id, [privateAsset.id], admin.headers)).statusCode).toBe(200);
  expect((await add(foreign.id, [publicAsset.id], admin.headers)).statusCode).toBe(200);
  const list = await read(endpoint + '?keyword=' + encodeURIComponent('兄弟部门'));
  expect(successEnvelope(projectsPageSchema).parse(list.json<unknown>()).data.total).toBe(0);
  const pool = await read(`${endpoint}/${project.id}/assets`);
  expect(
    successEnvelope(projectAssetsPageSchema)
      .parse(pool.json<unknown>())
      .data.items.map((item) => item.assetId),
  ).toEqual([publicAsset.id]);
  const signedForeign = await read(`${endpoint}/${project.id}/assets/${privateAsset.id}/preview`);
  expect(signedForeign.statusCode).toBe(404);
  const library = await read(`/api/v1/assets?projectId=${foreign.id}`);
  expect(library.statusCode).toBe(200);
  expect(library.json<unknown>()).toMatchObject({ data: { total: 0 } });
  await db.project.update({ where: { id: project.id }, data: { status: 'ARCHIVED' } });
  expect((await add(project.id, [publicAsset.id])).statusCode).toBe(409);
  expect((await read(`${endpoint}/${project.id}/sort-progress`)).statusCode).toBe(200);
});
