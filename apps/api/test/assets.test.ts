import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { PrismaClient } from '@prisma/client';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import {
  aiGenerationOutputDtoSchema,
  aiJobViewSchema,
  aiNodeTypesSchema,
  aiWorkflowDtoSchema,
  approvalInstanceDtoSchema,
  approvalTemplateDtoSchema,
  assetDtoSchema,
  assetStatusDtoSchema,
  colorGradesDtoSchema,
  completeUploadDtoSchema,
  dedupCheckDtoSchema,
  editorRenderResultSchema,
  errorEnvelopeSchema,
  gradePreviewDtoSchema,
  lutListDtoSchema,
  masterDetailSchema,
  masterDownloadDtoSchema,
  masterPageSchema,
  masterRenderDtoSchema,
  masterSpecDtoSchema,
  neutralColorGrade,
  nodeDefaults,
  platformAccountDtoSchema,
  platformCodeSchema,
  platformPresetDtoSchema,
  publishMockVideoSchema,
  publishTaskDtoSchema,
  publishTaskPageSchema,
  reviewCommentDtoSchema,
  reviewPlaybackSchema,
  sessionDtoSchema,
  stageChecksDtoSchema,
  successEnvelope,
  timelineSchema,
  uploadTicketDtoSchema,
  uploadedPartsDtoSchema,
  workflowGraphSchema,
} from '@video/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { seedDatabase } from '../prisma/seed-data.js';
import { createApp } from '../src/app.js';
import { AIEngineRegistry } from '../src/modules/ai/engine/registry.js';
import { provisionAI } from '../src/modules/ai/providers.service.js';
import { PlatformRegistry } from '../src/modules/publish/platforms/registry.js';
import { PlatformTokens } from '../src/modules/publish/platforms/tokens.js';
import { type PlatformAdapter } from '../src/modules/publish/platforms/types.js';
import { timelineHash } from '../src/shared/master-state.js';
import { AssetStorage } from '../src/shared/asset-storage.js';
import { type StorageConfig, makeStorageClient } from '../src/shared/storage.js';
import { runNext } from '../src/worker/process-asset.js';
import { tickAI } from '../src/worker/ai-queue.js';
import { claim, fail, recoverStale } from '../src/worker/queue.js';

const exec = promisify(execFile);
const cli = createRequire(import.meta.url).resolve('prisma/build/index.js');
const cwd = fileURLToPath(new URL('../', import.meta.url));
const origin = 'http://127.0.0.1:5173';
const password = randomUUID();
const name = 'videosystem-media-test-' + randomUUID().slice(0, 8);
const tools = {
  FFMPEG_PATH: process.env.FFMPEG_PATH || 'ffmpeg',
  FFPROBE_PATH: process.env.FFPROBE_PATH || 'ffprobe',
};
const root = '/api/v1/assets';
let container: StartedPostgreSqlContainer | undefined;
let seaweedStarted = false;
let temp: string | undefined;
let app: Awaited<ReturnType<typeof createApp>>;
let db: PrismaClient;
let storage: StorageConfig;
let store: AssetStorage;
type Headers = { authorization: string };
let admin: Headers;
let testLoginAddress = 1;

async function login(username: string) {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    remoteAddress: '127.0.0.' + testLoginAddress++,
    payload: { username, password },
  });
  expect(response.statusCode).toBe(200);
  const { data } = successEnvelope(sessionDtoSchema).parse(response.json<unknown>());
  return {
    id: data.user.id,
    departmentId: data.user.departmentId,
    headers: { authorization: 'Bearer ' + data.accessToken },
  };
}

function ticket(headers: Headers, input: Record<string, unknown>) {
  return app.inject({ method: 'POST', url: root + '/upload-tickets', payload: input, headers });
}

async function decodeTicket(headers: Headers, input: Record<string, unknown>) {
  const response = await ticket(headers, input);
  expect(response.statusCode, response.body).toBe(200);
  return successEnvelope(uploadTicketDtoSchema).parse(response.json<unknown>()).data;
}

async function put(url: string, payload: Buffer | Uint8Array) {
  const response = await fetch(url, {
    method: 'PUT',
    body: new Uint8Array(payload),
    headers: { Origin: origin },
  });
  expect(
    response.status,
    response.ok ? 'Presigned PUT' : (await response.text()).slice(0, 250),
  ).toBe(200);
  expect(response.headers.get('access-control-allow-origin')).toBe(origin);
}

async function parts(headers: Headers, id: string) {
  const response = await app.inject({ url: root + '/upload-tickets/' + id + '/parts', headers });
  expect(response.statusCode).toBe(200);
  return successEnvelope(uploadedPartsDtoSchema).parse(response.json<unknown>()).data.uploadedParts;
}

async function accept(
  headers: Headers,
  id: string,
  uploadedParts: Awaited<ReturnType<typeof parts>>,
) {
  const result = await app.inject({
    method: 'POST',
    url: root + '/upload-tickets/' + id + '/complete',
    payload: { parts: uploadedParts },
    headers,
  });
  expect(result.statusCode, result.body).toBe(202);
  return successEnvelope(completeUploadDtoSchema).parse(result.json<unknown>()).data.assetId;
}

function checksum(buffer: Buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

beforeAll(async () => {
  vi.stubEnv('AI_MOCK_ENGINE_ENABLED', 'true');
  vi.stubEnv('PUBLISH_MOCK_ENABLED', 'true');
  vi.stubEnv('TOKEN_ENCRYPTION_KEY', randomBytes(32).toString('hex'));
  container = await new PostgreSqlContainer('postgres:16-alpine')
    .withDatabase('video_asset_test')
    .withPassword(randomUUID())
    .withStartupTimeout(90000)
    .start();
  const databaseUrl = container.getConnectionUri();
  const bucket = 'video-fixture';
  const access = randomUUID();
  const secret = randomUUID();
  await exec(
    'docker',
    [
      'run',
      '--rm',
      '-d',
      '--name',
      name,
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
        AWS_ACCESS_KEY_ID: access,
        AWS_SECRET_ACCESS_KEY: secret,
        S3_BUCKET: bucket,
      },
      timeout: 90000,
    },
  );
  seaweedStarted = true;
  const { stdout } = await exec('docker', ['port', name, '8333/tcp']);
  const port = stdout.trim().split(':').at(-1);
  assert(port && /^\d+$/.test(port));
  const endpoint = 'http://127.0.0.1:' + port;
  let alive = false;
  for (let i = 0; i < 80 && !alive; i++) {
    alive = await fetch(endpoint + '/healthz', { signal: AbortSignal.timeout(1000) })
      .then((r) => r.ok)
      .catch(() => false);
    if (!alive) await setTimeout(300);
  }
  if (!alive) throw new Error('SeaweedFS fixture did not become healthy');
  storage = {
    STORAGE_ENDPOINT: endpoint,
    STORAGE_PUBLIC_ENDPOINT: endpoint,
    STORAGE_BUCKET: bucket,
    STORAGE_REGION: 'us-east-1',
    STORAGE_ACCESS_KEY_ID: access,
    STORAGE_SECRET_ACCESS_KEY: secret,
    STORAGE_FORCE_PATH_STYLE: true,
  };
  store = new AssetStorage(storage);
  await exec(process.execPath, [cli, 'migrate', 'deploy'], {
    cwd,
    env: { ...process.env, DATABASE_URL: databaseUrl },
    timeout: 90000,
  });
  db = new PrismaClient({ datasourceUrl: databaseUrl });
  await seedDatabase(db, password);
  app = await createApp(
    {
      ...storage,
      LOG_LEVEL: 'silent',
      DATABASE_URL: databaseUrl,
      JWT_SECRET: randomUUID(),
      JWT_REFRESH_SECRET: randomUUID(),
      CORS_ORIGIN: origin,
      TRUST_PROXY_HOPS: 0,
    },
    db,
  );
  admin = (await login('demo_admin')).headers;
  temp = await mkdtemp(join(tmpdir(), 'videosystem-media-fixture-'));
}, 180000);

afterAll(async () => {
  vi.unstubAllEnvs();
  try {
    store?.close();
    if (app) await app.close();
    else await db?.$disconnect();
  } finally {
    if (temp) await rm(temp, { recursive: true, force: true });
    await Promise.all([
      container?.stop(),
      seaweedStarted ? exec('docker', ['stop', '--timeout', '2', name]) : Promise.resolve(),
    ]);
  }
}, 30000);

describe('素材直传 / SeaweedFS 与 PostgreSQL', () => {
  it('runs an AI workflow through the database queue, independent engine, byte-checked S3 ingest and proxy', async () => {
    const r = new AIEngineRegistry({ AI_MOCK_ENGINE_ENABLED: 'true' }, tools.FFMPEG_PATH);
    await provisionAI(db, r);
    const owner = await login('demo_producer');
    const editor = await login('demo_editor');
    const prefix = '/api/v1/ai';
    const request = (
      method: 'POST' | 'PATCH' | 'GET',
      path: string,
      payload?: Record<string, unknown>,
      headers = owner.headers,
    ) => app.inject({ method, url: prefix + path, payload, headers });
    const nodeTypes = successEnvelope(aiNodeTypesSchema).parse(
      (await request('GET', '/node-types')).json<unknown>(),
    ).data;
    expect(nodeTypes.map(({ type }) => type)).toContain('SaveVideo');
    expect((await request('GET', '/providers')).statusCode).toBe(403);
    const queue = await request('GET', '/queue');
    expect(queue.body).not.toContain('baseUrl');
    expect(queue.body).not.toContain('mock-comfy');
    const inputBytes = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X4J0AAAAASUVORK5CYII=',
      'base64',
    );
    const sourceData = {
      name: 'AI 输入图片',
      originalName: 'source.png',
      type: 'IMAGE',
      status: 'READY',
      mimeType: 'image/png',
      sizeBytes: BigInt(inputBytes.length),
      checksum: checksum(inputBytes),
    } as const;
    const image = await db.asset.create({
      data: {
        ...sourceData,
        storageKey: 'fixture/ai-input.png',
        uploadedById: owner.id,
        departmentId: owner.departmentId,
      },
    });
    const otherId = randomUUID();
    const otherDepartment = await db.department.create({
      data: {
        id: otherId,
        code: 'AI-INPUT-ISOLATION',
        name: 'AI 隔离测试',
        path: `/${otherId}/`,
        level: 0,
      },
    });
    const privateImage = await db.asset.create({
      data: {
        ...sourceData,
        storageKey: 'fixture/ai-private-input.png',
        uploadedById: editor.id,
        departmentId: otherDepartment.id,
      },
    });
    const client = makeStorageClient(storage);
    try {
      await client.send(
        new PutObjectCommand({
          Bucket: storage.STORAGE_BUCKET,
          Key: image.storageKey,
          Body: inputBytes,
          ContentType: sourceData.mimeType,
        }),
      );
    } finally {
      client.destroy();
    }
    const nodes = ['LoadImage', 'CreateVideo', 'SaveVideo'].map((type, index) => {
      const definition = nodeTypes.find((item) => item.type === type);
      assert(definition);
      return {
        id: 'n' + index,
        type,
        pos: { x: index * 200, y: 60 },
        mode: 'ALWAYS',
        params: index === 0 ? { image: image.id } : nodeDefaults(definition),
        inputs: definition.inputs.map(({ name, type }) => ({ name, type })),
        outputs: definition.outputs,
      };
    });
    const graph = workflowGraphSchema.parse({
      version: 1,
      nodes,
      links: [
        { id: 'one', from: { node: 'n0', slot: 0 }, to: { node: 'n1', name: 'images' } },
        { id: 'two', from: { node: 'n1', slot: 0 }, to: { node: 'n2', name: 'video' } },
      ],
      outputs: [{ node: 'n2', slot: 0 }],
    });
    const create = await request('POST', '/workflows', {
      kind: 'LOCAL_COMFY',
      name: 'AI 真实回填验收',
      graphJson: graph,
      visibility: 'PRIVATE',
    });
    expect(create.statusCode, create.body).toBe(201);
    const workflow = successEnvelope(aiWorkflowDtoSchema).parse(create.json<unknown>()).data;
    expect(
      (await request('GET', '/workflows/' + workflow.id, undefined, editor.headers)).statusCode,
    ).toBe(404);
    const inaccessible = await request('POST', '/jobs', {
      workflowId: workflow.id,
      workflowVersion: 1,
      params: { inputs: [{ assetId: privateImage.id, role: 'n0:image' }] },
    });
    expect(inaccessible.statusCode).toBe(404);
    const submit = () =>
      request('POST', '/jobs', { workflowId: workflow.id, workflowVersion: 1, params: {} });
    const queued = await Promise.all([submit(), submit(), submit()]);
    expect(queued.map(({ statusCode }) => statusCode).sort()).toEqual([202, 202, 429]);
    const [first, second] = queued
      .filter(({ statusCode }) => statusCode === 202)
      .map((response) => successEnvelope(aiJobViewSchema).parse(response.json<unknown>()).data)
      .sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
    assert(first && second);
    expect(first.state).toBe('QUEUED');
    expect(first.position).toBe(1);
    expect((await request('GET', '/jobs/' + first.id, undefined, editor.headers)).statusCode).toBe(
      404,
    );
    const cancel = await request('POST', `/jobs/${second.id}/cancel`);
    expect(cancel.statusCode, cancel.body).toBe(200);
    expect(successEnvelope(aiJobViewSchema).parse(cancel.json<unknown>()).data.state).toBe(
      'CANCELED',
    );

    const jobRow = () => db.aIGenerationJob.findUniqueOrThrow({ where: { id: first.id } });
    const upload = vi.spyOn(store, 'uploadStream').mockRejectedValueOnce(new Error('fixture loss'));
    for (let i = 0; i < 20 && !(await jobRow()).errorMessage; i++) {
      await tickAI(db, store, r, tools);
      await setTimeout(350);
    }
    upload.mockRestore();
    expect((await jobRow()).errorMessage).toContain('AI_OUTPUT_INGEST_FAILED');
    const staged = await db.aIGenerationOutput.findFirstOrThrow({ where: { jobId: first.id } });
    expect(staged).toMatchObject({ ingested: false, assetId: null });
    expect(await db.asset.count({ where: { generatedByJobId: first.id } })).toBe(0);
    expect((await request('POST', `/outputs/${staged.id}/ingest`)).statusCode).toBe(202);
    for (let i = 0; i < 20 && (await jobRow()).state !== 'SUCCEEDED'; i++) {
      await tickAI(db, store, r, tools);
      if ((await jobRow()).errorMessage)
        throw new Error((await jobRow()).errorMessage ?? 'AI failed');
      await setTimeout(350);
    }
    const completed = await jobRow();
    expect(completed).toMatchObject({ state: 'SUCCEEDED', attempt: 1, progress: 100 });
    assert(completed.externalId);
    expect(completed.externalId).not.toBe(first.id);
    const outputs = successEnvelope(aiGenerationOutputDtoSchema.array()).parse(
      (await request('GET', `/jobs/${first.id}/outputs`)).json<unknown>(),
    ).data;
    expect(outputs).toHaveLength(1);
    const output = outputs[0];
    assert(output?.assetId);
    expect(output).toMatchObject({
      ingested: true,
      provenance: {
        workflow: { id: workflow.id, version: 1 },
        engine: { kind: 'LOCAL_COMFY' },
        inputs: [{ assetId: image.id, role: 'n0:image' }],
      },
    });
    expect('engineId' in output.provenance.engine).toBe(false);
    expect(await runNext(db, store, tools, 'test-ai-proxy')).toBe(true);
    const asset = await db.asset.findUniqueOrThrow({ where: { id: output.assetId } });
    expect(asset).toMatchObject({
      status: 'READY',
      source: 'AI_GENERATED',
      generatedByJobId: first.id,
      departmentId: owner.departmentId,
      width: 320,
      height: 180,
    });
    assert(asset.proxyKey);
    const read = await fetch(await store.signRead(asset.storageKey));
    const bytes = Buffer.from(await read.arrayBuffer());
    expect(read.status).toBe(200);
    expect(BigInt(bytes.length)).toBe(asset.sizeBytes);
    expect(checksum(bytes)).toBe(asset.checksum);
    const preview = await fetch(await store.signRead(asset.proxyKey));
    expect(preview.status).toBe(200);
    expect((await request('POST', `/outputs/${output.id}/ingest`)).statusCode).toBe(202);
    expect(await db.asset.count({ where: { generatedByJobId: first.id } })).toBe(1);
    expect((await request('POST', `/jobs/${first.id}/cancel`)).statusCode).toBe(409);

    const next = await submit();
    expect(next.statusCode, next.body).toBe(202);
    const pending = successEnvelope(aiJobViewSchema).parse(next.json<unknown>()).data;
    await tickAI(db, store, r, tools);
    const requested = await request('POST', `/jobs/${pending.id}/cancel`);
    expect(requested.statusCode, requested.body).toBe(200);
    expect(successEnvelope(aiJobViewSchema).parse(requested.json<unknown>()).data).toMatchObject({
      state: 'SUBMITTED',
      cancelRequested: true,
    });
    const cancellation = () => db.aIGenerationJob.findUniqueOrThrow({ where: { id: pending.id } });
    for (let i = 0; i < 10 && (await cancellation()).state !== 'CANCELED'; i++) {
      await setTimeout(350);
      await tickAI(db, store, r, tools);
    }
    expect((await cancellation()).state).toBe('CANCELED');
    expect(await db.aIGenerationOutput.count({ where: { jobId: pending.id } })).toBe(0);

    const save = await request('PATCH', '/workflows/' + workflow.id, {
      kind: 'LOCAL_COMFY',
      version: 1,
      graphJson: {
        ...graph,
        nodes: graph.nodes.map((node) =>
          node.id === 'n2' ? { ...node, type: 'PreviewImage', params: {} } : node,
        ),
        links: [
          graph.links[0],
          { id: 'preview', from: { node: 'n0', slot: 0 }, to: { node: 'n2', name: 'images' } },
        ],
      },
    });
    expect(save.statusCode, save.body).toBe(200);
    expect(
      (await request('PATCH', '/workflows/' + workflow.id, { kind: 'LOCAL_COMFY', version: 1 }))
        .statusCode,
    ).toBe(409);
    expect(
      (
        await request('POST', `/workflows/${workflow.id}/revisions/rollback`, {
          currentVersion: 2,
          targetVersion: 1,
        })
      ).statusCode,
    ).toBe(200);
    const noOutput = await request('POST', '/jobs', {
      workflowId: workflow.id,
      workflowVersion: 2,
      params: {},
    });
    const empty = successEnvelope(aiJobViewSchema).parse(noOutput.json<unknown>()).data;
    for (let i = 0; i < 20; i++) {
      await tickAI(db, store, r, tools);
      const current = await db.aIGenerationJob.findUniqueOrThrow({ where: { id: empty.id } });
      if (current.state === 'SUCCEEDED') break;
      expect(current.errorMessage).toBeNull();
      await setTimeout(350);
    }
    const end = await request('GET', '/jobs/' + empty.id);
    expect(successEnvelope(aiJobViewSchema).parse(end.json<unknown>()).data).toMatchObject({
      state: 'SUCCEEDED',
      outputs: [],
    });
    const project = await db.project.create({
      data: {
        name: 'AI 产出继续制作',
        code: 'AI-PRODUCTION',
        type: 'BRAND_VIDEO',
        ownerId: owner.id,
        departmentId: owner.departmentId,
      },
    });
    const call = (
      method: 'POST' | 'PATCH' | 'PUT',
      url: string,
      payload: Record<string, unknown> | undefined,
      headers = owner.headers,
    ) => app.inject({ method, url: '/api/v1' + url, payload, headers });
    const projectUrl = '/projects/' + project.id;
    expect((await call('PATCH', '/assets/' + asset.id, { rightsType: 'OWNED' })).statusCode).toBe(
      200,
    );
    expect((await call('POST', projectUrl + '/assets', { assetIds: [asset.id] })).statusCode).toBe(
      200,
    );
    expect(
      (
        await call('POST', projectUrl + '/assets/batch-update', {
          items: [{ assetId: asset.id, selection: 'PICKED' }],
        })
      ).statusCode,
    ).toBe(200);
    const created = await call('POST', projectUrl + '/versions', { title: 'AI 片段剪辑' });
    expect(created.statusCode, created.body).toBe(201);
    const version = await db.videoVersion.findFirstOrThrow({ where: { projectId: project.id } });
    const versionPath = '/versions/' + version.id;
    const transition = (toStage: string, useUngradedPreview = false) =>
      call('POST', versionPath + '/advance-stage', { toStage, useUngradedPreview });
    expect((await transition('ROUGH_CUT')).statusCode).toBe(200);
    const latest = await db.videoVersion.findUniqueOrThrow({ where: { id: version.id } });
    const durationMs = Math.min(1000, asset.durationMs ?? 0);
    const saved = await call('PUT', versionPath + '/timeline', {
      updatedAt: latest.updatedAt.toISOString(),
      timeline: {
        version: 1,
        durationMs,
        fps: 12,
        width: 320,
        height: 180,
        tracks: [
          {
            id: 'video',
            order: 0,
            type: 'video',
            clips: [
              {
                assetId: asset.id,
                ref: 'generated-video',
                sourceInMs: 0,
                sourceOutMs: durationMs,
                timelineStartMs: 0,
              },
            ],
          },
        ],
      },
    });
    expect(saved.statusCode, saved.body).toBe(200);
    expect((await transition('COLORING')).statusCode).toBe(200);
    expect((await call('POST', versionPath + '/review-preview', undefined)).statusCode).toBe(202);
    expect(await runNext(db, store, tools, 'ai-review')).toBe(true);
    expect((await transition('INTERNAL_REVIEW', true)).statusCode).toBe(200);
    const adminRole = await db.role.findUniqueOrThrow({ where: { code: 'admin' } });
    const templateResponse = await call(
      'POST',
      '/approval-templates',
      {
        name: 'AI 产出终审',
        nodes: [{ order: 1, name: '合规复核', type: 'ANY', roleIds: [adminRole.id] }],
      },
      admin,
    );
    const template = successEnvelope(approvalTemplateDtoSchema).parse(
      templateResponse.json<unknown>(),
    ).data;
    const approvalResponse = await call('POST', versionPath + '/submit-approval', {
      templateId: template.id,
    });
    expect(approvalResponse.statusCode, approvalResponse.body).toBe(201);
    const instance = successEnvelope(approvalInstanceDtoSchema).parse(
      approvalResponse.json<unknown>(),
    ).data;
    const [node] = instance.nodes;
    assert(node);
    expect(
      (await call('POST', '/approval-nodes/' + node.id + '/approve', {}, admin)).statusCode,
    ).toBe(200);
    expect(
      (await db.videoVersion.findUniqueOrThrow({ where: { id: version.id } })).productionStage,
    ).toBe('APPROVED');
    console.info(
      'AI job 202 / engine SUCCEEDED / SeaweedFS SHA-256 matched / READY proxy / no-output SUCCEEDED / generated Asset APPROVED',
    );
  }, 90000);

  it('renders and reuses multi-spec masters, preserves old downloads and scopes access', async () => {
    assert(temp);
    const fixture = temp;
    const owner = await login('demo_producer');
    const publisher = await login('demo_publisher');
    const call = (
      method: 'GET' | 'POST' | 'PUT' | 'DELETE',
      path: string,
      payload?: Record<string, unknown>,
      headers = publisher.headers,
    ) => app.inject({ method, url: '/api/v1' + path, payload, headers });
    const specsResult = await call('GET', '/master-specs');
    expect(specsResult.statusCode).toBe(200);
    const specs = successEnvelope(masterSpecDtoSchema.array()).parse(
      specsResult.json<unknown>(),
    ).data;
    expect(specs.filter(({ builtin }) => builtin)).toHaveLength(5);
    const builtin = specs.find(({ code }) => code === 'MASTER_4K_H');
    assert(builtin);
    expect((await call('DELETE', '/master-specs/' + builtin.id)).statusCode).toBe(409);
    expect((await call('PUT', '/master-specs/' + builtin.id, { code: 'CUSTOM' })).statusCode).toBe(
      409,
    );
    const defaultSpec = {
      code: 'MASTER_TEST_WIDE',
      displayName: '测试横版',
      aspectRatio: '16:9',
      width: 320,
      height: 180,
      fps: 25,
      videoCodec: 'h264',
      videoBitrate: 900,
      audioCodec: 'aac',
      audioBitrate: 128,
      audioChannels: 2,
      sampleRate: 48000,
      container: 'mp4',
      bitDepth: 8,
      colorSpace: 'bt709',
      audioLoudness: -23,
    };
    for (const invalid of [{ width: 321 }, { videoBitrate: 0 }, { audioLoudness: -80 }])
      expect((await call('POST', '/master-specs', { ...defaultSpec, ...invalid })).statusCode).toBe(
        400,
      );
    expect((await call('POST', '/master-specs', defaultSpec, owner.headers)).statusCode).toBe(403);
    const wideResponse = await call('POST', '/master-specs', defaultSpec);
    expect(wideResponse.statusCode, wideResponse.body).toBe(201);
    const wide = successEnvelope(masterSpecDtoSchema).parse(wideResponse.json<unknown>()).data;
    const verticalResponse = await call('POST', '/master-specs', {
      ...defaultSpec,
      code: 'MASTER_TEST_VERT',
      displayName: '测试竖版 10-bit',
      width: 180,
      height: 320,
      aspectRatio: '9:16',
      bitDepth: 10,
      colorSpace: 'bt2020',
      container: 'mov',
      audioCodec: 'pcm',
      audioBitDepth: 24,
      audioChannels: 6,
    });
    expect(verticalResponse.statusCode, verticalResponse.body).toBe(201);
    const vertical = successEnvelope(masterSpecDtoSchema).parse(
      verticalResponse.json<unknown>(),
    ).data;
    const source = join(temp, 'master-fixture.mp4');
    await exec(tools.FFMPEG_PATH, [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=320x180:rate=25',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000',
      '-af',
      'volume=6dB',
      '-t',
      '2',
      '-c:v',
      'libx264',
      '-threads',
      '1',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      source,
    ]);
    const bytes = await readFile(source);
    const project = await db.project.create({
      data: {
        name: '母版闭环验收',
        code: 'MASTER-PRODUCTION',
        type: 'BRAND_VIDEO',
        ownerId: owner.id,
        departmentId: owner.departmentId,
      },
    });
    const asset = await db.asset.create({
      data: {
        name: '母版源素材',
        originalName: 'master-fixture.mp4',
        type: 'VIDEO',
        mimeType: 'video/mp4',
        status: 'READY',
        storageKey: 'fixture/master.mp4',
        proxyKey: 'fixture/master.mp4',
        checksum: checksum(bytes),
        sizeBytes: BigInt(bytes.length),
        uploadedById: owner.id,
        departmentId: owner.departmentId,
        audioChannels: 1,
        durationMs: 2000,
        rightsType: 'OWNED',
      },
    });
    await store.uploadFile(asset.storageKey, source, asset.mimeType);
    await db.projectAsset.create({
      data: { projectId: project.id, assetId: asset.id, addedById: owner.id, selection: 'PICKED' },
    });
    const timeline = (durationMs: number) =>
      timelineSchema.parse({
        version: 1,
        durationMs,
        width: 320,
        height: 180,
        fps: 25,
        tracks: [
          {
            id: 'video',
            order: 0,
            type: 'video',
            clips: [
              {
                assetId: asset.id,
                ref: 'source',
                sourceInMs: 0,
                sourceOutMs: durationMs,
                timelineStartMs: 0,
              },
            ],
          },
        ],
      });
    const version = await db.videoVersion.create({
      data: {
        projectId: project.id,
        title: '母版验收版本',
        versionNo: 1,
        createdById: owner.id,
        productionStage: 'ROUGH_CUT',
        cutList: timeline(2000),
      },
    });
    const submit = (specIds: string[]) =>
      call('POST', '/versions/' + version.id + '/masters', { specIds });
    const batches = await Promise.all([
      submit([wide.id, vertical.id]),
      submit([vertical.id, wide.id, wide.id]),
    ]);
    expect(
      batches.map(({ statusCode }) => statusCode),
      batches.map(({ body }) => body).join('\n'),
    ).toEqual([202, 202]);
    const queued = batches.map(
      (response) =>
        successEnvelope(masterRenderDtoSchema.array()).parse(response.json<unknown>()).data,
    );
    expect(queued[0]?.map(({ id }) => id)).toEqual(queued[1]?.map(({ id }) => id));
    expect(await db.masterRender.count({ where: { versionId: version.id } })).toBe(2);
    for (let i = 0; i < 2; i++)
      expect(await runNext(db, store, tools, 'master-fixture')).toBe(true);
    const list = async (status = 'READY') => {
      const response = await call('GET', '/versions/' + version.id + '/masters?status=' + status);
      expect(response.statusCode, response.body).toBe(200);
      return successEnvelope(masterPageSchema).parse(response.json<unknown>()).data.items;
    };
    expect(await list()).toHaveLength(2);
    const [wideFile, verticalFile] = await Promise.all(
      [wide, vertical].map(async (spec) => {
        const pending = queued[0]?.find(({ specId }) => specId === spec.id);
        assert(pending);
        const response = await call('GET', '/masters/' + pending.id);
        expect(response.statusCode, response.body).toBe(200);
        expect(response.body).not.toContain('storageKey');
        const row = successEnvelope(masterDetailSchema).parse(response.json<unknown>()).data;
        assert(row.download);
        const downloaded = await fetch(row.download.url);
        expect(downloaded.status).toBe(200);
        const body = Buffer.from(await downloaded.arrayBuffer());
        expect(checksum(body)).toBe(row.checksum);
        const file = join(fixture, spec.code + '.' + spec.container);
        await writeFile(file, body);
        const { stdout } = await exec(tools.FFPROBE_PATH, [
          '-v',
          'error',
          '-show_entries',
          'stream=codec_name,width,height,pix_fmt,color_primaries,channels',
          '-of',
          'compact',
          file,
        ]);
        return { row, stdout };
      }),
    );
    assert(wideFile && verticalFile);
    expect(wideFile.stdout).toContain('width=320|height=180|pix_fmt=yuv420p');
    expect(wideFile.stdout).toContain('color_primaries=bt709');
    expect(verticalFile.stdout).toContain('width=180|height=320|pix_fmt=yuv420p10le');
    expect(verticalFile.stdout).toContain('color_primaries=bt2020');
    expect(verticalFile.stdout).toContain('codec_name=pcm_s24le|channels=6');
    const repeat = await submit([wide.id]);
    expect(
      successEnvelope(masterRenderDtoSchema.array()).parse(repeat.json<unknown>()).data[0]?.id,
    ).toBe(wideFile.row.id);
    const edited = await call(
      'PUT',
      '/versions/' + version.id + '/timeline',
      {
        updatedAt: version.updatedAt.toISOString(),
        timeline: timeline(1600),
      },
      owner.headers,
    );
    expect(edited.statusCode, edited.body).toBe(200);
    const prior = await list('SUPERSEDED');
    expect(prior).toHaveLength(2);
    expect(prior.every(({ stale }) => stale)).toBe(true);
    const oldDownload = await call('POST', '/masters/' + wideFile.row.id + '/download-url');
    const signed = successEnvelope(masterDownloadDtoSchema).parse(oldDownload.json<unknown>()).data;
    expect((await fetch(signed.url)).status).toBe(200);
    const newResponse = await submit([wide.id]);
    const replacement = successEnvelope(masterRenderDtoSchema.array()).parse(
      newResponse.json<unknown>(),
    ).data[0];
    assert(replacement);
    expect(replacement.sourceTimelineHash).not.toBe(wideFile.row.sourceTimelineHash);
    expect(await runNext(db, store, tools, 'master-fixture')).toBe(true);
    expect((await list()).map(({ id }) => id)).toEqual([replacement.id]);
    const changedSpec = await call('PUT', '/master-specs/' + wide.id, { videoBitrate: 1200 });
    expect(changedSpec.statusCode, changedSpec.body).toBe(200);
    expect(await list()).toHaveLength(0);
    const failedResponse = await submit([wide.id]);
    const failed = successEnvelope(masterRenderDtoSchema.array()).parse(
      failedResponse.json<unknown>(),
    ).data[0];
    assert(failed?.jobId);
    await writeFile(source, 'invalid video bytes');
    await store.uploadFile(asset.storageKey, source, asset.mimeType);
    for (let i = 0; i < 3; i++) {
      await db.mediaJob.update({ where: { id: failed.jobId }, data: { runAfter: new Date(0) } });
      expect(await runNext(db, store, tools, 'master-fixture')).toBe(true);
    }
    const failures = await list('FAILED');
    expect(failures.map(({ id }) => id)).toEqual([failed.id]);
    expect(failures[0]?.errorMessage).toMatch(/Invalid data/i);
    const old = await db.masterRender.findUniqueOrThrow({ where: { id: wideFile.row.id } });
    expect((await call('DELETE', '/masters/' + old.id)).statusCode).toBe(200);
    expect((await call('GET', '/masters/' + old.id)).statusCode).toBe(404);
    assert(old.storageKey);
    expect((await fetch(await store.signRead(old.storageKey))).status).toBe(200);
    expect((await call('DELETE', '/master-specs/' + vertical.id)).statusCode).toBe(200);
    expect(
      (await call('GET', '/masters/' + verticalFile.row.id, undefined, owner.headers)).statusCode,
    ).toBe(403);
    const outsider = await login('demo_viewer');
    const viewerRole = await db.role.findUniqueOrThrow({ where: { code: 'viewer' } });
    const readMaster = await db.permission.findUniqueOrThrow({ where: { code: 'master:read' } });
    const grant = await db.rolePermission.create({
      data: { roleId: viewerRole.id, permissionId: readMaster.id },
    });
    const otherId = randomUUID();
    const outsideDepartment = await db.department.create({
      data: {
        id: otherId,
        name: '母版隔离测试',
        code: 'MASTER-OUTSIDE',
        level: 0,
        path: '/' + otherId + '/',
      },
    });
    await db.user.update({
      where: { id: outsider.id },
      data: { departmentId: outsideDepartment.id },
    });
    try {
      expect(
        (await call('GET', '/masters/' + verticalFile.row.id, undefined, outsider.headers))
          .statusCode,
      ).toBe(404);
      expect(
        (
          await call(
            'POST',
            '/masters/' + verticalFile.row.id + '/download-url',
            undefined,
            outsider.headers,
          )
        ).statusCode,
      ).toBe(404);
      const invisible = await call('GET', '/masters', undefined, outsider.headers);
      expect(successEnvelope(masterPageSchema).parse(invisible.json<unknown>()).data.total).toBe(0);
    } finally {
      await db.user.update({
        where: { id: outsider.id },
        data: { departmentId: outsider.departmentId },
      });
      await db.rolePermission.delete({
        where: { roleId_permissionId: { roleId: grant.roleId, permissionId: grant.permissionId } },
      });
    }
    console.info(
      'MASTER 5 built-ins / 2 concurrent specs reused / BT.709 8-bit + BT.2020 10-bit PCM / SUPERSEDED S3 GET 200 / soft-delete keeps object',
    );
  }, 90000);

  it('publishes six Mock variants with durable idempotency, backoff, recovery, scheduling and authorization', async () => {
    assert(temp);
    const fixtureDir = temp;
    const publisher = await login('demo_publisher');
    const owner = await login('demo_producer');
    const call = (
      method: 'POST' | 'PATCH' | 'GET',
      path: string,
      payload?: Record<string, unknown>,
      headers = publisher.headers,
    ) => app.inject({ method, url: '/api/v1' + path, payload, headers });
    const expectedPlatforms = platformCodeSchema.options;
    const presets = successEnvelope(platformPresetDtoSchema.array()).parse(
      (await call('GET', '/platforms')).json<unknown>(),
    ).data;
    expect(presets.map(({ code }) => code)).toEqual(expectedPlatforms);
    expect(presets.every(({ enabled, mode }) => enabled && mode === 'MOCK')).toBe(true);
    const accountFor = async (platform: (typeof expectedPlatforms)[number], name: string) => {
      const added = await call('POST', '/platform-accounts', { platform, displayName: name });
      expect(added.statusCode, added.body).toBe(201);
      const account = successEnvelope(platformAccountDtoSchema).parse(added.json<unknown>()).data;
      const active = await call('POST', '/platform-accounts/' + account.id + '/mock-authorize');
      expect(active.statusCode, active.body).toBe(200);
      return successEnvelope(platformAccountDtoSchema).parse(active.json<unknown>()).data;
    };
    const accounts = await Promise.all(
      expectedPlatforms.map((code) => accountFor(code, '测试 ' + code)),
    );
    const [douyin] = accounts;
    assert(douyin);
    const sealed = await db.platformAccount.findUniqueOrThrow({ where: { id: douyin.id } });
    const envKey = process.env.TOKEN_ENCRYPTION_KEY;
    assert(envKey && sealed.accessTokenEnc && sealed.refreshTokenEnc);
    const tokens = new PlatformTokens(Buffer.from(envKey, 'hex'));
    expect(tokens.open(sealed.accessTokenEnc)).toMatch(/^[a-f0-9]{64}$/);
    const queried = await call('GET', '/platform-accounts');
    expect(queried.body).not.toContain(sealed.accessTokenEnc);
    expect(queried.body).not.toContain(tokens.open(sealed.accessTokenEnc));
    expect((await call('POST', '/platform-accounts/' + douyin.id + '/authorize')).statusCode).toBe(
      501,
    );
    expect((await call('GET', '/publish-tasks', undefined, owner.headers)).statusCode).toBe(403);

    const file = join(fixtureDir, 'mock-platform-master.mp4');
    await exec(tools.FFMPEG_PATH, [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=320x180:rate=25',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=400',
      '-t',
      '1',
      '-c:v',
      'libx264',
      '-threads',
      '1',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      file,
    ]);
    const bytes = await readFile(file);
    const key = 'fixture/mock-publishing.mp4';
    await store.uploadFile(key, file, 'video/mp4');
    const asset = await db.asset.create({
      data: {
        name: '发布测试母版源片',
        originalName: 'source.mp4',
        type: 'VIDEO',
        mimeType: 'video/mp4',
        status: 'READY',
        durationMs: 1000,
        sizeBytes: BigInt(bytes.length),
        checksum: checksum(bytes),
        storageKey: key,
        proxyKey: key,
        rightsType: 'OWNED',
        uploadedById: owner.id,
        departmentId: owner.departmentId,
      },
    });
    const project = await db.project.create({
      data: {
        name: '六平台 Mock 流水线',
        code: 'PUBLISH-MOCK',
        type: 'BRAND_VIDEO',
        ownerId: owner.id,
        departmentId: owner.departmentId,
      },
    });
    await db.projectAsset.create({
      data: { projectId: project.id, assetId: asset.id, addedById: owner.id, selection: 'PICKED' },
    });
    const timeline = timelineSchema.parse({
      version: 1,
      width: 320,
      height: 180,
      fps: 25,
      durationMs: 1000,
      tracks: [
        {
          id: 'video',
          type: 'video',
          order: 0,
          clips: [
            {
              assetId: asset.id,
              ref: 'source',
              sourceInMs: 0,
              sourceOutMs: 1000,
              timelineStartMs: 0,
            },
          ],
        },
      ],
    });
    const version = await db.videoVersion.create({
      data: {
        versionNo: 1,
        title: '待定版',
        projectId: project.id,
        createdById: owner.id,
        cutList: timeline,
        productionStage: 'ROUGH_CUT',
      },
    });
    const spec = await db.masterSpec.findUniqueOrThrow({ where: { code: 'MASTER_1080_H' } });
    const master = await db.masterRender.create({
      data: {
        versionId: version.id,
        specId: spec.id,
        storageKey: key,
        status: 'READY',
        sourceTimelineHash: timelineHash(timeline),
        sizeBytes: BigInt(bytes.length),
        checksum: checksum(bytes),
        renderedAt: new Date(),
        createdById: owner.id,
      },
    });
    const plan = (items: Record<string, unknown>[]) =>
      call('POST', '/versions/' + version.id + '/publish-plan', {
        masterRenderId: master.id,
        items,
      });
    const items = accounts.map((account) => ({
      platform: account.platform,
      accountId: account.id,
      title: '发布短片',
      description: '测试内容',
      aspectRatio: ['DOUYIN', 'KUAISHOU', 'CHANNELS', 'XIAOHONGSHU'].includes(account.platform)
        ? '9:16'
        : '16:9',
      ...(account.platform === 'DOUYIN' ? { crop: { x: 0.65, y: 0.2, w: 0.12, h: 0.4 } } : {}),
    }));
    expect((await plan(items)).statusCode).toBe(409);
    await db.videoVersion.update({
      where: { id: version.id },
      data: {
        approvedAt: new Date(),
        lockedAt: new Date(),
        lockedById: owner.id,
        status: 'APPROVED',
        productionStage: 'APPROVED',
      },
    });
    const preset = items.find(({ platform }) => platform === 'XIAOHONGSHU');
    assert(preset);
    expect((await plan([{ ...preset, title: '长'.repeat(21) }])).statusCode).toBe(400);
    const futureAccount = await accountFor('DOUYIN', '可取消计划');
    const scheduledAt = new Date(Date.now() + 3600000);
    const futurePlan = await plan([
      {
        platform: futureAccount.platform,
        accountId: futureAccount.id,
        title: '未来发布',
        aspectRatio: '9:16',
        publishAt: scheduledAt.toISOString(),
      },
    ]);
    expect(futurePlan.statusCode, futurePlan.body).toBe(202);
    const future = successEnvelope(publishTaskDtoSchema.array()).parse(futurePlan.json<unknown>())
      .data[0];
    assert(future);
    expect(await runNext(db, store, tools, 'publish-schedule')).toBe(true);
    const hold = await db.mediaJob.findUniqueOrThrow({
      where: { idempotencyKey: 'publish:' + future.id + ':upload' },
    });
    expect(hold.runAfter.valueOf()).toBe(scheduledAt.valueOf());
    expect(await runNext(db, store, tools, 'publish-schedule')).toBe(false);
    expect((await call('POST', '/publish-tasks/' + future.id + '/cancel')).statusCode).toBe(200);

    const created = await Promise.all([plan(items), plan(items)]);
    expect(
      created.map(({ statusCode }) => statusCode),
      created.map(({ body }) => body).join('\n'),
    ).toEqual([202, 202]);
    const plans = created.map(
      (r) => successEnvelope(publishTaskDtoSchema.array()).parse(r.json<unknown>()).data,
    );
    expect(plans[0]?.map(({ id }) => id)).toEqual(plans[1]?.map(({ id }) => id));
    expect(plans[0]).toHaveLength(6);
    const taskId = (code: string) => plans[0]?.find(({ platform }) => platform === code)?.id ?? '';
    const channels = accounts.find((account) => account.platform === 'CHANNELS');
    assert(channels);
    const expired = new Date(Date.now() - 1000);
    await db.platformAccount.update({
      where: { id: channels.id },
      data: { tokenExpiresAt: expired },
    });
    const registry = new PlatformRegistry({
      PUBLISH_MOCK_ENABLED: 'true',
      PUBLISH_PUBLIC_ORIGIN: origin,
      PUBLISH_MOCK_DOUYIN_SCENARIO: 'RATE_LIMITED',
      PUBLISH_MOCK_XIAOHONGSHU_SCENARIO: 'TOKEN_EXPIRED',
      PUBLISH_MOCK_YOUTUBE_SCENARIO: 'PROCESSING_DELAY',
    });
    let sawLimit = false;
    let beforeRestart: string | null = null;
    for (let i = 0; i < 90; i++) {
      await runNext(db, store, tools, 'publish-integration-' + i, registry);
      const latest = await db.publishTask.findMany({ where: { versionId: version.id } });
      const limited = latest.find(
        ({ platform, accountId }) => platform === 'DOUYIN' && accountId === douyin.id,
      );
      if (limited?.errorCode === 'PLATFORM_RATE_LIMITED') sawLimit = true;
      const delayed = latest.find(({ platform }) => platform === 'YOUTUBE');
      if (delayed?.platformTaskId && delayed.status === 'PUBLISHING' && !beforeRestart) {
        beforeRestart = delayed.platformTaskId;
        const upload = await db.mediaJob.findUniqueOrThrow({
          where: { idempotencyKey: 'publish:' + delayed.id + ':upload' },
        });
        const stale = new Date(Date.now() - 3 * 3600000);
        await db.mediaJob.update({
          where: { id: upload.id },
          data: {
            status: 'RUNNING',
            workerId: 'previous-process',
            attempt: 1,
            startedAt: stale,
            updatedAt: stale,
          },
        });
        expect(await recoverStale(db)).toBe(1);
        expect((await call('POST', '/publish-tasks/' + delayed.id + '/cancel')).statusCode).toBe(
          409,
        );
      }
      if (
        latest.filter(({ status }) => status === 'PUBLISHED').length === 5 &&
        latest.some(({ platform, status }) => platform === 'XIAOHONGSHU' && status === 'FAILED')
      )
        break;
      await setTimeout(260);
    }
    expect(sawLimit).toBe(true);
    expect(beforeRestart).toBeTruthy();
    const failed = await db.publishTask.findUniqueOrThrow({ where: { id: taskId('XIAOHONGSHU') } });
    expect(failed).toMatchObject({
      status: 'FAILED',
      retryCount: 0,
      errorCode: 'PLATFORM_TOKEN_EXPIRED',
    });
    expect((await call('POST', '/publish-tasks/' + failed.id + '/retry')).statusCode).toBe(409);
    expect(
      await db.platformAccount.findUniqueOrThrow({ where: { id: failed.accountId } }),
    ).toMatchObject({ status: 'INVALID' });
    expect(
      (await call('POST', '/platform-accounts/' + failed.accountId + '/mock-authorize')).statusCode,
    ).toBe(200);
    expect((await call('POST', '/publish-tasks/' + failed.id + '/retry')).statusCode).toBe(200);
    const resumed = new PlatformRegistry({
      PUBLISH_MOCK_ENABLED: 'true',
      PUBLISH_PUBLIC_ORIGIN: origin,
    });
    for (let i = 0; i < 45; i++) {
      await runNext(db, store, tools, 'publish-restart', resumed);
      if (
        (await db.publishTask.findUniqueOrThrow({ where: { id: failed.id } })).status ===
        'PUBLISHED'
      )
        break;
      await setTimeout(260);
    }
    const status = await call('GET', '/publish-tasks?status=PUBLISHED&projectId=' + project.id);
    const published = successEnvelope(publishTaskPageSchema).parse(status.json<unknown>()).data;
    expect(published.items).toHaveLength(6);
    const refreshed = await db.platformAccount.findUniqueOrThrow({ where: { id: channels.id } });
    expect(refreshed.tokenExpiresAt?.valueOf()).toBeGreaterThan(expired.valueOf());
    expect(new Set(published.items.map(({ platformTaskId }) => platformTaskId)).size).toBe(6);
    expect(published.items.find(({ platform }) => platform === 'YOUTUBE')?.platformTaskId).toBe(
      beforeRestart,
    );
    expect(published.items.find(({ platform }) => platform === 'DOUYIN')?.retryCount).toBe(1);
    const exports = await db.publishTask.findMany({
      where: { versionId: version.id, status: 'PUBLISHED' },
    });
    expect(new Set(exports.map(({ exportKey }) => exportKey)).size).toBe(6);
    for (const code of ['DOUYIN', 'YOUTUBE']) {
      const row = published.items.find(({ platform }) => platform === code);
      assert(row);
      expect(row.publishUrl).toBe(origin + '/publish/mock/' + row.id);
      const playback = successEnvelope(publishMockVideoSchema).parse(
        (await call('GET', '/publish-tasks/' + row.id + '/mock-video')).json<unknown>(),
      ).data;
      const raw = await fetch(playback.videoUrl);
      expect(raw.status).toBe(200);
      const variant = join(fixtureDir, code.toLowerCase() + '-variant.mp4');
      await writeFile(variant, Buffer.from(await raw.arrayBuffer()));
      const { stdout } = await exec(tools.FFPROBE_PATH, [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=width,height,codec_name',
        '-of',
        'compact',
        variant,
      ]);
      expect(stdout).toContain(
        code === 'DOUYIN' ? 'width=1080|height=1920' : 'width=1920|height=1080',
      );
    }
    expect(
      (await db.videoVersion.findUniqueOrThrow({ where: { id: version.id } })).productionStage,
    ).toBe('APPROVED');

    const uncertainAccount = await accountFor('DOUYIN', '平台回包丢失');
    const uncertainPlan = await plan([
      {
        platform: uncertainAccount.platform,
        accountId: uncertainAccount.id,
        title: '平台回包丢失',
        aspectRatio: '9:16',
      },
    ]);
    expect(uncertainPlan.statusCode, uncertainPlan.body).toBe(202);
    const [uncertain] = successEnvelope(publishTaskDtoSchema.array()).parse(
      uncertainPlan.json<unknown>(),
    ).data;
    assert(uncertain);
    const base = resumed.get('DOUYIN');
    const acceptedThenDisconnected = vi.fn<PlatformAdapter['publish']>(async (context, mediaId) => {
      await base.publish(context, mediaId);
      throw new Error('Connection lost after acceptance');
    });
    const query = vi.fn<PlatformAdapter['queryPublishStatus']>();
    vi.spyOn(resumed, 'get').mockReturnValue({
      code: base.code,
      displayName: base.displayName,
      mock: false,
      ensureAuthorized: (account) => base.ensureAuthorized(account),
      uploadMedia: (context) => base.uploadMedia(context),
      publish: acceptedThenDisconnected,
      queryPublishStatus: query,
    });
    await expect
      .poll(
        async () => {
          await runNext(db, store, tools, 'publish-lost-response', resumed);
          return db.publishTask.findUniqueOrThrow({ where: { id: uncertain.id } });
        },
        { timeout: 20000, interval: 260 },
      )
      .toMatchObject({
        status: 'FAILED',
        errorCode: 'PLATFORM_SUBMISSION_UNCONFIRMED',
        retryCount: 0,
        platformTaskId: null,
      });
    expect(acceptedThenDisconnected).toHaveBeenCalledTimes(1);
    expect(query).not.toHaveBeenCalled();
    const detail = await call('GET', '/publish-tasks/' + uncertain.id);
    expect(detail.statusCode).toBe(200);
    const uncertainDetail = successEnvelope(publishTaskDtoSchema).parse(detail.json<unknown>()).data;
    expect(uncertainDetail.canRetry).toBe(false);
    expect(uncertainDetail.errorMessage).toContain('核实发布结果');
    expect((await call('POST', '/publish-tasks/' + uncertain.id + '/retry')).statusCode).toBe(409);
    console.info(
      'PUBLISH six Mock platforms / FFmpeg variants / 429 retried / stale lease recovered / ambiguous submission blocked / S3 GET 200',
    );
  }, 110000);

  it('真实预签名 PUT 和 GET 返回 200，原字节完全一致', async () => {
    const client = makeStorageClient(storage);
    const object = { Bucket: storage.STORAGE_BUCKET, Key: 'acceptance/' + randomUUID() };
    const bytes = Buffer.from('Stage 4 exact-byte presigning');
    try {
      const signedPut = await getSignedUrl(client, new PutObjectCommand(object), { expiresIn: 60 });
      await put(signedPut, bytes);
      const signedGet = await getSignedUrl(client, new GetObjectCommand(object), { expiresIn: 60 });
      const response = await fetch(signedGet, { headers: { Origin: origin } });
      expect(response.status).toBe(200);
      expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
      console.info('presigned PUT 200 / GET 200 / ' + bytes.length + ' bytes exact match');
    } finally {
      try {
        await client.send(new DeleteObjectCommand(object));
      } finally {
        client.destroy();
      }
    }
  }, 20000);

  it('runs scoped review, HLS, FFmpeg comments, concurrent returns, resubmission, ANY and ALL on PostgreSQL', async () => {
    assert(temp);
    const producer = (await login('demo_producer')).headers;
    const reviewUser = await login('demo_reviewer');
    const reviewer = reviewUser.headers;
    const lead = await login('demo_department_lead');
    const legal = (await login('demo_legal')).headers;
    const publisher = (await login('demo_publisher')).headers;
    const program = await db.project.findUniqueOrThrow({ where: { code: 'PRJ-DEMO-001' } });
    const project = await db.project.create({
      data: {
        code: 'REVIEW-FIXTURE',
        name: '审片流程测试',
        type: 'BRAND_VIDEO',
        departmentId: program.departmentId,
        ownerId: program.ownerId,
      },
    });
    const sourcePath = join(temp, 'review-source.mp4');
    await exec(
      tools.FFMPEG_PATH,
      [
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        'testsrc2=size=64x36:rate=5',
        '-t',
        '300',
        '-c:v',
        'libx264',
        '-threads',
        '1',
        '-y',
        sourcePath,
      ],
      { timeout: 30000 },
    );
    const objectKey = 'review-fixtures/source.mp4';
    await store.uploadFile(objectKey, sourcePath, 'video/mp4');
    const source = await readFile(sourcePath);
    const asset = await db.asset.create({
      data: {
        name: '审片素材',
        originalName: 'review-source.mp4',
        type: 'VIDEO',
        mimeType: 'video/mp4',
        status: 'READY',
        storageKey: objectKey,
        proxyKey: objectKey,
        sizeBytes: source.length,
        checksum: checksum(source),
        uploadedById: program.ownerId,
        departmentId: program.departmentId,
        durationMs: 300000,
      },
    });
    await db.projectAsset.create({
      data: { projectId: project.id, assetId: asset.id, addedById: project.ownerId },
    });
    const cutList = timelineSchema.parse({
      version: 1,
      width: 64,
      height: 36,
      fps: 5,
      durationMs: 300000,
      tracks: [
        {
          id: 'video',
          order: 0,
          type: 'video',
          clips: [
            {
              ref: 'review-clip',
              assetId: asset.id,
              timelineStartMs: 0,
              sourceInMs: 0,
              sourceOutMs: 300000,
            },
          ],
        },
      ],
    });
    const version = await db.videoVersion.create({
      data: {
        projectId: project.id,
        title: '长片验收',
        versionNo: 1,
        createdById: project.ownerId,
        cutList: { ...cutList, tracks: [], durationMs: 0 },
      },
    });
    const prefix = '/api/v1';
    const versionPath = '/versions/' + version.id;
    async function post(
      path: string,
      payload: Record<string, unknown> | undefined,
      headers = producer,
      expected = 200,
    ) {
      const response = await app.inject({ method: 'POST', url: prefix + path, headers, payload });
      expect(response.statusCode, response.body).toBe(expected);
      return response;
    }
    const get = (path: string, headers = producer) => app.inject({ url: prefix + path, headers });
    const advanceStage = (toStage: string, expected = 200, useUngradedPreview = false) =>
      post(versionPath + '/advance-stage', { toStage, useUngradedPreview }, producer, expected);
    const checks = async (ungraded = false) => {
      const response = await get(versionPath + '/stage-checks?ungraded=' + ungraded);
      expect(response.statusCode, response.body).toBe(200);
      return successEnvelope(stageChecksDtoSchema).parse(response.json<unknown>()).data;
    };
    const readVersion = () => db.videoVersion.findUniqueOrThrow({ where: { id: version.id } });
    const saveTimeline = async (expected: number) => {
      const response = await app.inject({
        method: 'PUT',
        url: prefix + versionPath + '/timeline',
        headers: producer,
        payload: { timeline: cutList, updatedAt: (await readVersion()).updatedAt.toISOString() },
      });
      expect(response.statusCode, response.body).toBe(expected);
    };
    const role = async (code: string) => (await db.role.findUniqueOrThrow({ where: { code } })).id;
    const templateInput = {
      name: '验收审批',
      nodes: [
        {
          order: 1,
          name: '初审',
          type: 'ANY',
          roleIds: [await role('department_lead'), await role('publisher')],
        },
        {
          order: 2,
          name: '联合审批',
          type: 'ALL',
          roleIds: [await role('department_lead'), await role('legal')],
        },
      ],
    };
    await post('/approval-templates', templateInput, reviewer, 403);
    const template = successEnvelope(approvalTemplateDtoSchema).parse(
      (await post('/approval-templates', templateInput, admin, 201)).json<unknown>(),
    ).data;

    await advanceStage('COLORING', 409);
    expect((await checks()).canAdvance).toBe(false);
    await db.projectAsset.update({
      where: { projectId_assetId: { projectId: project.id, assetId: asset.id } },
      data: { selection: 'PICKED' },
    });
    await advanceStage('ROUGH_CUT', 409);
    await saveTimeline(409);
    await db.asset.update({ where: { id: asset.id }, data: { rightsType: 'OWNED' } });
    await advanceStage('ROUGH_CUT');
    await advanceStage('COLORING', 409);
    await saveTimeline(200);
    await advanceStage('COLORING');
    await advanceStage('INTERNAL_REVIEW', 409);
    await post(versionPath + '/review-preview', undefined, producer, 202);
    expect(await runNext(db, store, tools, 'review-proxy')).toBe(true);
    expect((await checks(true)).canAdvance).toBe(true);
    await advanceStage('INTERNAL_REVIEW', 200, true);
    await saveTimeline(409);

    const playbackResponse = await get(versionPath + '/review/playback', reviewer);
    expect(playbackResponse.statusCode, playbackResponse.body).toBe(200);
    const playback = successEnvelope(reviewPlaybackSchema).parse(
      playbackResponse.json<unknown>(),
    ).data;
    assert(playback.hlsPath && playback.mp4Url);
    expect(playback.mode).toBe('ungraded');
    const cookie = playbackResponse.cookies.find(({ name }) => name === 'video_review');
    assert(cookie);
    expect(cookie.httpOnly).toBe(true);
    expect((await app.inject({ url: playback.hlsPath })).statusCode).toBe(401);
    const manifest = await app.inject({
      url: playback.hlsPath,
      cookies: { video_review: cookie.value },
    });
    expect(manifest.statusCode, manifest.body.slice(0, 120)).toBe(200);
    expect(manifest.headers['content-type']).toContain('application/vnd.apple.mpegurl');
    expect(manifest.body).toContain('#EXT-X-ENDLIST');
    const remoteDepartment = randomUUID();
    await db.department.create({
      data: {
        id: remoteDepartment,
        code: 'REVIEW-OUTSIDE',
        name: '另一部门',
        path: '/' + remoteDepartment + '/',
        level: 0,
      },
    });
    await db.user.update({
      where: { id: reviewUser.id },
      data: { departmentId: remoteDepartment },
    });
    expect((await get(versionPath + '/comments', reviewer)).statusCode).toBe(404);
    expect(
      (await app.inject({ url: playback.hlsPath, cookies: { video_review: cookie.value } }))
        .statusCode,
    ).toBe(404);
    await db.user.update({
      where: { id: reviewUser.id },
      data: { departmentId: reviewUser.departmentId },
    });
    const segments = manifest.body.split('\n').filter((line) => line.startsWith('http'));
    expect(segments).toHaveLength(50);
    const firstSegment = segments[0];
    const lastSegment = segments.at(-1);
    assert(firstSegment && lastSegment);
    for (const url of [firstSegment, lastSegment]) {
      const response = await fetch(url, { headers: { Origin: origin } });
      expect(response.status).toBe(200);
      expect(response.headers.get('access-control-allow-origin')).toBe(origin);
      expect(new Uint8Array(await response.arrayBuffer())[0]).toBe(0x47);
    }
    const range = await fetch(playback.mp4Url, { headers: { Range: 'bytes=0-63' } });
    expect(range.status).toBe(206);
    const mp4Header = Buffer.from(await range.arrayBuffer()).toString('ascii');
    expect(mp4Header).toContain('ftyp');
    expect(mp4Header).toContain('moov');

    const generic = successEnvelope(reviewCommentDtoSchema).parse(
      (
        await post(versionPath + '/comments', { body: '整体确认音画' }, reviewer, 201)
      ).json<unknown>(),
    ).data;
    expect(generic).toMatchObject({ timecodeMs: null, frameStatus: null });
    const timed = successEnvelope(reviewCommentDtoSchema).parse(
      (
        await post(
          versionPath + '/comments',
          { timecodeMs: 1234, clipRef: 'review-clip', body: '这个镜头需确认' },
          reviewer,
          201,
        )
      ).json<unknown>(),
    ).data;
    expect(timed).toMatchObject({ timecodeMs: 1234, frameStatus: 'QUEUED', frameUrl: null });
    await post(versionPath + '/comments', { timecodeMs: 300000, body: '越界' }, reviewer, 400);
    expect(await runNext(db, store, tools, 'review-frame')).toBe(true);
    const comments = successEnvelope(reviewCommentDtoSchema.array()).parse(
      (await get(versionPath + '/comments', reviewer)).json<unknown>(),
    ).data;
    const frameUrl = comments.find(({ id }) => id === timed.id)?.frameUrl;
    assert(frameUrl);
    const image = await fetch(frameUrl);
    expect(image.status).toBe(200);
    expect(Buffer.from(await image.arrayBuffer()).subarray(0, 2)).toEqual(Buffer.from([255, 216]));
    await post(versionPath + '/submit-approval', { templateId: template.id }, producer, 409);
    for (const comment of [generic, timed])
      await post(
        '/comments/' + comment.id + '/resolve',
        { reply: '已复核', action: 'RESOLVED' },
        reviewer,
      );
    await db.asset.update({ where: { id: asset.id }, data: { rightsType: 'UNKNOWN' } });
    await post(versionPath + '/submit-approval', { templateId: template.id }, producer, 409);
    await db.asset.update({ where: { id: asset.id }, data: { rightsType: 'OWNED' } });

    async function submit() {
      return successEnvelope(approvalInstanceDtoSchema).parse(
        (
          await post(versionPath + '/submit-approval', { templateId: template.id }, producer, 201)
        ).json<unknown>(),
      ).data;
    }
    for (const target of ['SORTING', 'ROUGH_CUT', 'COLORING']) {
      const instance = await submit();
      const node = instance.nodes[0];
      assert(node);
      await post(versionPath + '/submit-approval', { templateId: template.id }, producer, 409);
      const rejected = await Promise.all(
        [lead.headers, publisher].map((headers) =>
          app.inject({
            method: 'POST',
            url: prefix + '/approval-nodes/' + node.id + '/reject',
            headers,
            payload: { returnToStage: target, comment: '需要重新制作' },
          }),
        ),
      );
      expect(rejected.map(({ statusCode }) => statusCode).sort()).toEqual([200, 409]);
      expect(await readVersion()).toMatchObject({
        id: version.id,
        productionStage: target,
        status: 'IN_PROGRESS',
        lockedAt: null,
        lockedById: null,
        approvedAt: null,
      });
      expect(await db.approvalNode.findUniqueOrThrow({ where: { id: node.id } })).toMatchObject({
        status: 'REJECTED',
        returnToStage: target,
        comment: '需要重新制作',
      });
      await saveTimeline(200);
      if (target === 'SORTING') await advanceStage('ROUGH_CUT');
      if (target !== 'COLORING') await advanceStage('COLORING');
      await advanceStage('INTERNAL_REVIEW', 200, true);
    }
    const final = await submit();
    const [any, all] = final.nodes;
    assert(any && all);
    const changeTemplate = await app.inject({
      method: 'PUT',
      url: prefix + '/approval-templates/' + template.id,
      headers: admin,
      payload: {
        ...templateInput,
        active: false,
        nodes: [{ ...templateInput.nodes[0], order: 1, name: '新节点名称' }],
      },
    });
    expect(changeTemplate.statusCode, changeTemplate.body).toBe(200);
    const frozen = successEnvelope(approvalInstanceDtoSchema).parse(
      (await get('/approval-instances/' + final.id)).json<unknown>(),
    ).data;
    expect(frozen.nodes.map(({ name }) => name)).toEqual(['初审', '联合审批']);
    await post('/approval-nodes/' + all.id + '/approve', {}, legal, 409);
    await post('/approval-nodes/' + any.id + '/approve', {}, legal, 403);
    await post('/approval-nodes/' + any.id + '/approve', { comment: '初审通过' }, publisher);
    await post('/approval-nodes/' + all.id + '/approve', { comment: '版权已复核' }, legal);
    expect((await readVersion()).productionStage).toBe('APPROVING');
    await post('/approval-nodes/' + all.id + '/approve', {}, legal, 409);
    await post('/approval-nodes/' + all.id + '/approve', {}, lead.headers);
    expect(await readVersion()).toMatchObject({
      productionStage: 'APPROVED',
      status: 'APPROVED',
      lockedById: lead.id,
    });
    const approved = await readVersion();
    expect(approved.lockedAt).toBeInstanceOf(Date);
    expect(approved.approvedAt).toBeInstanceOf(Date);
    await saveTimeline(409);
    await post(versionPath + '/export-master', undefined, producer, 409);
    const history = successEnvelope(approvalInstanceDtoSchema.array()).parse(
      (await get(versionPath + '/approvals')).json<unknown>(),
    ).data;
    expect(history.map(({ status }) => status)).toEqual([
      'APPROVED',
      'REJECTED',
      'REJECTED',
      'REJECTED',
    ]);
    const voteCount = await db.approvalNodeAssignee.count({
      where: {
        node: { instance: { versionId: version.id } },
        actedAt: { not: null },
        ip: { not: null },
      },
    });
    expect(voteCount).toBe(6);
  }, 180000);

  it('uploads LUTs and renders ordered clip/global grades on the worker without publishing an obsolete preview', async () => {
    assert(temp);
    const colorist = await login('demo_colorist');
    const reviewer = await login('demo_reviewer');
    const project = await db.project.findUniqueOrThrow({ where: { code: 'PRJ-DEMO-001' } });
    const uploadCube = async (filename: string, source: string) => {
      const bytes = Buffer.from(source);
      const t = await decodeTicket(admin, {
        filename,
        mimeType: 'application/octet-stream',
        type: 'LUT',
        sizeBytes: String(bytes.length),
        checksum: checksum(bytes),
      });
      const [part] = t.uploadUrls;
      assert(part);
      await put(part.url, bytes);
      const id = await accept(admin, t.uploadId, await parts(admin, t.uploadId));
      expect(await runNext(db, store, tools, 'grade-fixture')).toBe(true);
      return id;
    };
    const cube =
      'TITLE "Invert"\nDOMAIN_MIN 0.125 0 0\nDOMAIN_MAX 0.625 1 1\nLUT_3D_SIZE 2\n1 1 1\n0 1 1\n1 0 1\n0 0 1\n1 1 0\n0 1 0\n1 0 0\n0 0 0\n';
    const lutId = await uploadCube('grade-invert.cube', cube);
    const invalidLutId = await uploadCube('grade-invalid.cube', 'LUT_3D_SIZE 2\n1 1 1\n');
    const foreignLutId = await uploadCube('grade-foreign.cube', cube.replace('Invert', 'Foreign'));
    const foreignDepartmentId = randomUUID();
    await db.department.create({
      data: {
        id: foreignDepartmentId,
        code: 'GRADE-FOREIGN',
        name: '调色隔离验证',
        path: '/' + foreignDepartmentId + '/',
        level: 0,
      },
    });
    await db.asset.update({
      where: { id: foreignLutId },
      data: { departmentId: foreignDepartmentId },
    });
    expect(await db.asset.findUnique({ where: { id: lutId } })).toMatchObject({
      type: 'LUT',
      status: 'READY',
      width: null,
      durationMs: null,
      proxyKey: null,
    });
    expect(await db.asset.findUnique({ where: { id: invalidLutId } })).toMatchObject({
      status: 'QUARANTINED',
    });
    const luts = await app.inject({
      url: '/api/v1/luts?keyword=grade-',
      headers: colorist.headers,
    });
    expect(luts.statusCode, luts.body).toBe(200);
    expect(successEnvelope(lutListDtoSchema).parse(luts.json<unknown>()).data).toEqual([
      { id: lutId, name: 'grade-invert.cube' },
    ]);

    const path = join(temp, 'grade-source.mp4');
    await exec(
      tools.FFMPEG_PATH,
      [
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        'testsrc2=size=160x90:rate=25',
        '-t',
        '1',
        '-c:v',
        'libx264',
        '-threads',
        '1',
        '-y',
        path,
      ],
      { timeout: 20000 },
    );
    const objectKey = 'grading/' + randomUUID() + '.mp4';
    await store.uploadFile(objectKey, path, 'video/mp4');
    const asset = await db.asset.create({
      data: {
        name: '视频调色验证',
        rightsType: 'OWNED',
        originalName: 'grade-source.mp4',
        type: 'VIDEO',
        mimeType: 'video/mp4',
        status: 'READY',
        storageKey: objectKey,
        proxyKey: objectKey,
        sizeBytes: (await readFile(path)).length,
        checksum: checksum(await readFile(path)),
        uploadedById: project.ownerId,
        departmentId: project.departmentId,
        durationMs: 1000,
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
    const cutList = timelineSchema.parse({
      version: 1,
      width: 160,
      height: 90,
      fps: 25,
      durationMs: 1000,
      tracks: [
        {
          id: 'video',
          order: 0,
          type: 'video',
          clips: [
            {
              ref: 'test-clip',
              assetId: asset.id,
              timelineStartMs: 0,
              sourceInMs: 0,
              sourceOutMs: 1000,
            },
          ],
        },
      ],
    });
    const version = await db.videoVersion.create({
      data: {
        projectId: project.id,
        title: '调色集成测试',
        versionNo: 91,
        createdById: project.ownerId,
        productionStage: 'COLORING',
        cutList,
      },
    });
    const url = '/api/v1/versions/' + version.id;
    const save = (updatedAt: string, grades: unknown[], headers = colorist.headers) =>
      app.inject({ method: 'PUT', url: url + '/grades', headers, payload: { updatedAt, grades } });
    const initial = version.updatedAt.toISOString();
    const clip = {
      ...neutralColorGrade,
      scope: 'CLIP',
      clipRef: 'test-clip',
      lutAssetId: lutId,
      lutIntensity: 0.65,
    };
    const global = {
      ...neutralColorGrade,
      brightness: 0.1,
      saturation: 0.8,
      temperature: -0.1,
      shadows: { hue: 0, sat: 0.2, light: 0 },
      midtones: { hue: 0.5, sat: 0.1, light: 0 },
    };
    expect((await save(initial, [clip], reviewer.headers)).statusCode).toBe(403);
    expect((await save(initial, [{ ...clip, lutAssetId: foreignLutId }])).statusCode).toBe(404);
    expect((await save(initial, [{ ...clip, clipRef: 'nonexistent' }])).statusCode).toBe(400);
    expect((await save(initial, [global, global])).statusCode).toBe(400);
    const saved = await save(initial, [global, clip]);
    expect(saved.statusCode, saved.body).toBe(200);
    const revision = successEnvelope(colorGradesDtoSchema).parse(saved.json<unknown>()).data
      .updatedAt;
    expect((await save(initial, [global])).statusCode).toBe(409);
    expect(
      await db.auditLog.count({ where: { targetId: version.id, action: 'version.grades.save' } }),
    ).toBe(1);

    async function enqueue(endpoint: string, headers = colorist.headers) {
      const response = await app.inject({ method: 'POST', url: url + endpoint, headers });
      expect(response.statusCode, response.body).toBe(202);
      return successEnvelope(editorRenderResultSchema).parse(response.json<unknown>()).data;
    }
    async function preview() {
      const response = await app.inject({ url: url + '/grade-preview', headers: colorist.headers });
      expect(response.statusCode, response.body).toBe(200);
      return successEnvelope(gradePreviewDtoSchema).parse(response.json<unknown>()).data;
    }
    async function runJob(id: string) {
      expect(await runNext(db, store, tools, 'grade-integration')).toBe(true);
      const response = await app.inject({ url: url + '/renders/' + id, headers: admin });
      expect(response.statusCode, response.body).toBe(200);
      const result = successEnvelope(editorRenderResultSchema).parse(response.json<unknown>()).data;
      expect(result.status, result.errorMessage ?? '').toBe('SUCCEEDED');
      assert(result.url);
      const media = await fetch(result.url);
      expect(media.status).toBe(200);
      return Buffer.from(await media.arrayBuffer());
    }
    const stale = await enqueue('/grade-preview');
    expect(stale).toMatchObject({ kind: 'graded', status: 'QUEUED', url: null });
    expect(await db.mediaJob.findUniqueOrThrow({ where: { id: stale.id } })).toMatchObject({
      type: 'GRADED_PROXY',
    });
    expect(await preview()).toMatchObject({ url: null, gradeDirty: true });
    const next = await save(revision, [clip, { ...global, brightness: 0.2 }]);
    expect(next.statusCode, next.body).toBe(200);
    await runJob(stale.id);
    expect(await preview()).toMatchObject({ url: null, gradeDirty: true });
    const reference = await enqueue('/grade-preview/reference');
    const raw = await runJob(reference.id);
    const current = await enqueue('/grade-preview');
    expect(current.id).not.toBe(stale.id);
    expect((await enqueue('/grade-preview')).id).toBe(current.id);
    const graded = await runJob(current.id);
    const published = await preview();
    expect(published.gradeDirty).toBe(false);
    expect(published.url).not.toBeNull();
    const exportJob = await enqueue('/export-master', admin);
    const exported = await runJob(exportJob.id);
    expect(exported).toEqual(graded);
    async function firstFrame(file: string, bytes: Buffer) {
      await writeFile(file, bytes);
      const { stdout } = await exec(
        tools.FFMPEG_PATH,
        [
          '-v',
          'error',
          '-i',
          file,
          '-frames:v',
          '1',
          '-pix_fmt',
          'rgb24',
          '-threads',
          '1',
          '-f',
          'rawvideo',
          '-',
        ],
        { encoding: 'buffer', timeout: 15000 },
      );
      expect(stdout.byteLength).toBe(160 * 90 * 3);
      return stdout;
    }
    const [rawPixels, gradedPixels] = await Promise.all([
      firstFrame(join(temp, 'grade-reference.mp4'), raw),
      firstFrame(join(temp, 'grade-output.mp4'), graded),
    ]);
    expect(gradedPixels).not.toEqual(rawPixels);
    console.info(
      'GRADED_PROXY 202 / worker SUCCEEDED / signed GET 200 / graded preview and export match',
    );

    const latest = await preview();
    const empty = { ...cutList, durationMs: 0, tracks: [] };
    const removal = await app.inject({
      method: 'PUT',
      url: url + '/timeline',
      headers: admin,
      payload: { updatedAt: latest.updatedAt, timeline: empty },
    });
    expect(removal.statusCode, removal.body).toBe(200);
    const afterRemoval = await preview();
    expect(afterRemoval.gradeDirty).toBe(true);
    expect((await save(afterRemoval.updatedAt, [global])).statusCode).toBe(200);
    expect(
      await db.colorGrade.count({
        where: { versionId: version.id, clipRef: 'test-clip', deletedAt: null },
      }),
    ).toBe(1);
  }, 120000);

  it('分片续传、部门快照和可见性贯穿 worker 转码与读回', async () => {
    if (!temp) throw new Error('Missing media fixture directory');
    const source = join(temp, 'tiny.mp4');
    await exec(
      tools.FFMPEG_PATH,
      [
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        'testsrc2=size=320x180:rate=12',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:sample_rate=44100',
        '-t',
        '1',
        '-threads',
        '1',
        '-c:v',
        'libx264',
        '-c:a',
        'aac',
        '-y',
        source,
      ],
      { timeout: 15000 },
    );
    const padding = Buffer.alloc(8 * 1024 * 1024);
    padding.writeUInt32BE(padding.length);
    padding.write('free', 4, 'ascii');
    const bytes = Buffer.concat([await readFile(source), padding]);
    const metadata = {
      filename: 'sample.mp4',
      sizeBytes: String(bytes.length),
      checksum: checksum(bytes),
      mimeType: 'video/mp4',
      type: 'VIDEO',
    };
    const editor = await login('demo_editor');
    const viewer = await login('demo_viewer');
    const other = randomUUID();
    await db.department.create({
      data: {
        id: other,
        code: 'MEDIA-SIBLING',
        name: '素材测试兄弟部门',
        level: 0,
        path: '/' + other + '/',
      },
    });
    expect((await ticket(editor.headers, { ...metadata, departmentId: other })).statusCode).toBe(
      400,
    );
    expect(
      (await ticket(editor.headers, { ...metadata, mimeType: 'application/pdf' })).statusCode,
    ).toBe(400);
    expect(
      (await ticket(editor.headers, { ...metadata, sizeBytes: '21474836481' })).statusCode,
    ).toBe(400);
    const first = await decodeTicket(editor.headers, metadata);
    expect(first.uploadUrls).toHaveLength(2);
    const [one] = first.uploadUrls;
    assert(one);
    expect(new URL(one.url).searchParams.get('X-Amz-SignedHeaders')).toContain('content-length');
    await put(one.url, bytes.subarray(0, first.partSize));
    const unauthorized = await app.inject({
      url: root + '/upload-tickets/' + first.uploadId + '/parts',
      headers: viewer.headers,
    });
    expect(unauthorized.statusCode).toBe(403);
    for (const userId of [editor.id, viewer.id]) {
      expect(
        (
          await app.inject({
            method: 'PUT',
            url: '/api/v1/admin/users/' + userId + '/department',
            headers: admin,
            payload: { departmentId: other },
          })
        ).statusCode,
      ).toBe(200);
    }
    await db.uploadTicket.update({
      where: { id: first.uploadId },
      data: { expiresAt: new Date(0) },
    });
    const resumed = await decodeTicket(editor.headers, metadata);
    expect(resumed.uploadId).toBe(first.uploadId);
    expect(resumed.uploadedParts.map(({ partNumber }) => partNumber)).toEqual([1]);
    const [two] = resumed.uploadUrls;
    assert(two);
    expect(two.partNumber).toBe(2);
    const incomplete = await app.inject({
      method: 'POST',
      url: root + '/upload-tickets/' + resumed.uploadId + '/complete',
      headers: editor.headers,
      payload: { parts: resumed.uploadedParts },
    });
    expect(incomplete.statusCode).toBe(409);
    expect(errorEnvelopeSchema.parse(incomplete.json<unknown>()).error.code).toBe(
      'UPLOAD_PARTS_INCOMPLETE',
    );
    await put(two.url, bytes.subarray(first.partSize));
    const uploaded = await parts(editor.headers, resumed.uploadId);
    const assetId = await accept(editor.headers, resumed.uploadId, uploaded);
    expect(await accept(editor.headers, resumed.uploadId, uploaded)).toBe(assetId);
    expect(await db.mediaJob.count({ where: { targetId: assetId } })).toBe(1);
    expect(await db.asset.findUnique({ where: { id: assetId } })).toMatchObject({
      status: 'UPLOADING',
      departmentId: editor.departmentId,
    });
    expect(await runNext(db, store, tools, 'integration')).toBe(true);
    const job = await db.mediaJob.findFirstOrThrow({ where: { targetId: assetId } });
    expect(job.status, job.errorMessage ?? '').toBe('SUCCEEDED');
    const detail = await app.inject({ url: root + '/' + assetId, headers: editor.headers });
    const asset = successEnvelope(assetDtoSchema).parse(detail.json<unknown>()).data;
    expect(asset).toMatchObject({
      status: 'READY',
      departmentId: editor.departmentId,
      width: 320,
      height: 180,
      fps: 12,
      codec: 'h264',
      sizeBytes: String(bytes.length),
      sampleRate: 44100,
      audioChannels: 1,
    });
    assert(asset.originalUrl && asset.proxyUrl && asset.thumbnailUrl && asset.waveformUrl);
    const original = await fetch(asset.originalUrl);
    expect(original.status).toBe(200);
    expect(checksum(Buffer.from(await original.arrayBuffer()))).toBe(metadata.checksum);
    expect((await fetch(asset.proxyUrl)).status).toBe(200);
    await expect(
      app.inject({ url: root + '/' + assetId, headers: viewer.headers }),
    ).resolves.toMatchObject({ statusCode: 404 });
    const hidden = await app.inject({ url: root + '?keyword=sample', headers: viewer.headers });
    expect(hidden.json<unknown>()).toMatchObject({ data: { total: 0 } });
    const updated = await app.inject({
      method: 'PATCH',
      url: root + '/' + assetId,
      headers: admin,
      payload: { isPublic: true },
    });
    expect(updated.statusCode, updated.body).toBe(200);
    expect(
      (await app.inject({ url: root + '?isPublic=true', headers: viewer.headers })).json<unknown>(),
    ).toMatchObject({ data: { total: 1 } });
    const reused = await app.inject({
      method: 'POST',
      url: root + '/dedup-check',
      headers: editor.headers,
      payload: { checksum: metadata.checksum },
    });
    expect(successEnvelope(dedupCheckDtoSchema).parse(reused.json<unknown>()).data).toMatchObject({
      exists: true,
      asset: { id: assetId },
    });
    expect(
      (
        await app.inject({
          method: 'POST',
          url: root + '/bulk-tags',
          headers: admin,
          payload: { assetIds: [assetId], tags: ['实测'] },
        })
      ).statusCode,
    ).toBe(200);
    const deleted = await app.inject({
      method: 'DELETE',
      url: root + '/' + assetId,
      headers: admin,
    });
    expect(deleted.statusCode).toBe(200);
    await expect(
      app.inject({ url: root + '/' + assetId, headers: editor.headers }),
    ).resolves.toMatchObject({ statusCode: 404 });
    console.info(
      'multipart PUT x2, ticket expiry/resume, worker H.264 proxy + thumbnail + waveform, original SHA-256 match',
    );
  }, 90000);

  it('校验失败隔离素材，队列原子领用、递增退避及僵死任务回收', async () => {
    const bytes = Buffer.from('valid plain text with an invalid declared digest');
    const t = await decodeTicket(admin, {
      filename: 'bad.txt',
      mimeType: 'text/plain',
      type: 'DOCUMENT',
      sizeBytes: String(bytes.length),
      checksum: '1'.repeat(64),
    });
    const [part] = t.uploadUrls;
    assert(part);
    await put(part.url, bytes);
    const id = await accept(admin, t.uploadId, await parts(admin, t.uploadId));
    expect(await runNext(db, store, tools, 'quarantine')).toBe(true);
    const state = await app.inject({ url: root + '/' + id + '/status', headers: admin });
    expect(successEnvelope(assetStatusDtoSchema).parse(state.json<unknown>()).data).toMatchObject({
      status: 'QUARANTINED',
    });
    const quarantined = await app.inject({ url: root + '/' + id, headers: admin });
    expect(
      successEnvelope(assetDtoSchema).parse(quarantined.json<unknown>()).data.originalUrl,
    ).toBeNull();

    const queued = await db.mediaJob.create({
      data: { type: 'PROXY_TRANSCODE', targetType: 'ASSET', targetId: id, params: {} },
    });
    const claimed = (await Promise.all([claim(db, 'worker-a'), claim(db, 'worker-b')])).filter(
      (value) => value !== null,
    );
    expect(claimed).toHaveLength(1);
    const [job] = claimed;
    assert(job && job.id === queued.id);
    const now = new Date();
    await fail(db, job, new Error('transient fixture'), now);
    const retry = await db.mediaJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(retry).toMatchObject({
      status: 'QUEUED',
      attempt: 1,
      runAfter: new Date(now.getTime() + 2000),
    });
    const second = await claim(db, 'worker-c', retry.runAfter);
    assert(second);
    await fail(db, second, new Error('transient fixture'), retry.runAfter);
    const later = await db.mediaJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(later).toMatchObject({
      status: 'QUEUED',
      attempt: 2,
      runAfter: new Date(retry.runAfter.getTime() + 4000),
    });
    const third = await claim(db, 'worker-c', later.runAfter);
    assert(third);
    await fail(db, third, new Error('transient fixture'), later.runAfter);
    expect(await db.mediaJob.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({
      status: 'FAILED',
      attempt: 3,
    });

    const stale = await db.mediaJob.create({
      data: {
        type: 'PROXY_TRANSCODE',
        targetType: 'ASSET',
        targetId: id,
        params: {},
        status: 'RUNNING',
        attempt: 1,
        workerId: 'crashed',
        updatedAt: new Date(now.getTime() - 3 * 3600000),
      },
    });
    expect(await recoverStale(db, now)).toBe(1);
    expect(await db.mediaJob.findUniqueOrThrow({ where: { id: stale.id } })).toMatchObject({
      status: 'QUEUED',
      workerId: null,
    });
  }, 45000);
});
