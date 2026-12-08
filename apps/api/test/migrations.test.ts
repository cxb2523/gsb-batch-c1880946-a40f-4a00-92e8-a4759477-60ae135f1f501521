import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { Prisma, PrismaClient } from '@prisma/client';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { permissionCodeSchema } from '@video/contracts';
import { verify } from 'argon2';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { seedDatabase } from '../prisma/seed-data.js';

const execFileAsync = promisify(execFile);
const prismaCli = createRequire(import.meta.url).resolve('prisma/build/index.js');
const cwd = fileURLToPath(new URL('../', import.meta.url));
const password = randomUUID();

const aiTables = [
  'ai_providers',
  'ai_models',
  'ai_workflows',
  'ai_workflow_revisions',
  'ai_generation_jobs',
  'ai_generation_outputs',
  'ai_workers',
];

let container: StartedPostgreSqlContainer | undefined;
let db: PrismaClient;
let migrateOutput: string;
let databaseUrl: string;

function runMigrationCommand(...args: string[]) {
  return execFileAsync(process.execPath, [prismaCli, 'migrate', ...args], {
    cwd,
    env: { ...process.env, DATABASE_URL: databaseUrl },
    timeout: 90000,
  });
}

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16-alpine')
    .withDatabase('video_migration_test')
    .withPassword(randomUUID())
    .withStartupTimeout(90000)
    .start();
  databaseUrl = container.getConnectionUri();
  db = new PrismaClient({ datasourceUrl: databaseUrl });
  migrateOutput = (await runMigrationCommand('deploy')).stdout;
}, 180000);

afterAll(async () => {
  try {
    await db?.$disconnect();
  } finally {
    await container?.stop();
  }
}, 30000);

describe('初始迁移 / PostgreSQL 16', () => {
  it('从空库部署全部 Prisma 表，再次部署没有待执行迁移', async () => {
    expect(migrateOutput).toMatch(/Applying migration .*_initial_schema/);
    const [version] = await db.$queryRaw<{ version: number }[]>`
      SELECT current_setting('server_version_num')::int AS version
    `;
    expect(Math.trunc((version?.version ?? 0) / 10000)).toBe(16);
    const tables = await db.$queryRaw<{ name: string }[]>`
      SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public'
    `;
    const names = tables.map(({ name }) => name).sort();
    expect(names).toEqual(
      [
        ...Prisma.dmmf.datamodel.models.map((model) => model.dbName ?? model.name),
        '_prisma_migrations',
      ].sort(),
    );
    expect(names).toEqual(expect.arrayContaining(aiTables));
    expect((await runMigrationCommand('deploy')).stdout).toContain(
      'No pending migrations to apply.',
    );
    const diff = await runMigrationCommand(
      'diff',
      '--from-schema-datasource',
      'prisma',
      '--to-schema-datamodel',
      'prisma',
    );
    expect(diff.stdout).toContain('No difference detected.');
    const [history] = await db.$queryRaw<{ count: number }[]>`
      SELECT count(*)::int AS count FROM "_prisma_migrations"
      WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
    `;
    expect(history?.count).toBe(3);
    expect(await db.platformPreset.count()).toBe(6);
  }, 100000);

  it('只约束有效账号的用户名和邮箱，软删除后可以复用', async () => {
    const department = await db.department.create({
      data: { code: 'MIGRATION_TEST', name: '迁移测试部门', path: '/migration-test/', level: 0 },
    });
    const fixture = {
      username: 'migration_user',
      email: 'migration@example.test',
      displayName: '迁移测试',
      departmentId: department.id,
      passwordHash: 'test-hash',
    };
    const original = await db.user.create({ data: fixture });
    await expect(db.user.create({ data: { ...fixture, email: null } })).rejects.toMatchObject({
      code: 'P2002',
    });
    await expect(
      db.user.create({ data: { ...fixture, username: 'another_user' } }),
    ).rejects.toMatchObject({ code: 'P2002' });
    await db.user.update({ where: { id: original.id }, data: { deletedAt: new Date() } });
    await expect(db.user.create({ data: fixture })).resolves.toMatchObject({
      username: fixture.username,
    });
  });

  it('重复种子保留已有账号并生成九个角色、五套母版规格及演示项目', async () => {
    await seedDatabase(db, password);
    await seedDatabase(db, randomUUID());
    const users = await db.user.findMany({
      where: { username: { startsWith: 'demo_' } },
      include: { roles: { include: { role: true } } },
    });
    expect(users).toHaveLength(9);
    expect(new Set(users.flatMap(({ roles }) => roles.map(({ role }) => role.code))).size).toBe(9);
    const admin = users.find(({ username }) => username === 'demo_admin');
    expect(admin?.passwordHash).toMatch(/^\$argon2id\$/);
    expect(await verify(admin?.passwordHash ?? '', password)).toBe(true);
    expect(await db.permission.count()).toBe(permissionCodeSchema.options.length);
    expect(await db.masterSpec.count({ where: { builtin: true } })).toBe(5);
    expect(await db.videoVersion.count({ where: { project: { code: 'PRJ-DEMO-001' } } })).toBe(1);
  });

  it('固定 AI 任务的工作流版本，并区分普通上传和 AI 产物的溯源', async () => {
    const actor = await db.user.create({
      data: {
        username: 'migration_ai',
        displayName: '迁移测试 AI 账号',
        passwordHash: 'test-hash',
        department: {
          create: {
            code: 'MIGRATION_AI',
            name: '迁移测试 AI 部门',
            path: '/migration-ai/',
            level: 0,
          },
        },
      },
    });
    const graph = { version: 1, nodes: [], links: [], outputs: [] };
    const workflow = await db.aIWorkflow.create({
      data: {
        name: '迁移测试工作流',
        kind: 'LOCAL_COMFY',
        graphJson: graph,
        departmentId: actor.departmentId,
        createdById: actor.id,
        revisions: { create: { version: 1, graphJson: graph, createdById: actor.id } },
      },
    });
    const jobData = {
      workflowId: workflow.id,
      workflowVersion: 1,
      kind: workflow.kind,
      requestJson: graph,
      paramsJson: {},
      createdById: actor.id,
      departmentId: actor.departmentId,
    };
    await expect(
      db.aIGenerationJob.create({ data: { ...jobData, workflowVersion: 2 } }),
    ).rejects.toMatchObject({ code: 'P2003' });
    const job = await db.aIGenerationJob.create({ data: jobData });
    const assetData = {
      name: '迁移测试素材',
      type: 'VIDEO' as const,
      originalName: 'test.mp4',
      mimeType: 'video/mp4',
      sizeBytes: 21474836480n,
      checksum: 'a'.repeat(64),
      uploadedById: actor.id,
      departmentId: actor.departmentId,
    };
    const uploaded = await db.asset.create({
      data: { ...assetData, storageKey: 'migration/upload.mp4' },
    });
    expect(uploaded).toMatchObject({
      source: 'UPLOAD',
      provenance: null,
      generatedByJobId: null,
      isPublic: false,
      sizeBytes: assetData.sizeBytes,
    });
    await expect(
      db.asset.create({
        data: { ...assetData, storageKey: 'migration/invalid.mp4', source: 'AI_GENERATED' },
      }),
    ).rejects.toThrow('ck_assets_source_provenance');
    const provenance = {
      workflow: { id: workflow.id, name: workflow.name, version: job.workflowVersion },
      engine: { kind: job.kind, engineId: 'migration-test' },
      models: [],
      params: {},
      inputs: [],
      generatedAt: new Date().toISOString(),
    };
    const outputData = {
      jobId: job.id,
      mediaKind: 'VIDEO' as const,
      sourceRef: { kind: 'storage', key: 'migration/ai.mp4' },
      filename: 'ai.mp4',
      provenance,
    };
    await expect(
      db.aIGenerationOutput.create({
        data: { ...outputData, assetId: uploaded.id, ingested: true, ingestedAt: new Date() },
      }),
    ).rejects.toMatchObject({ code: 'P2003' });
    const assets = await db.$transaction(async (tx) => {
      const ingested = [];
      for (const filename of ['ai.mp4', 'ai-2.mp4']) {
        const asset = await tx.asset.create({
          data: {
            ...assetData,
            storageKey: 'migration/' + filename,
            source: 'AI_GENERATED',
            provenance,
            generatedByJobId: job.id,
          },
        });
        await tx.aIGenerationOutput.create({
          data: {
            ...outputData,
            filename,
            assetId: asset.id,
            ingested: true,
            ingestedAt: new Date(),
          },
        });
        ingested.push(asset);
      }
      return ingested;
    });
    expect(assets.every((asset) => asset.generatedByJobId === job.id)).toBe(true);
    expect(await db.aIGenerationOutput.count({ where: { jobId: job.id, ingested: true } })).toBe(2);
  });
});
