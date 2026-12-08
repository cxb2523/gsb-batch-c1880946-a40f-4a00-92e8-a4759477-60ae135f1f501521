import { randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';

import type { AIGenerationJob, AIProvider, Prisma, PrismaClient } from '@prisma/client';
import {
  type StoredProvenance,
  jsonObjectSchema,
  storedProvenanceSchema,
  workflowGraphSchema,
} from '@video/contracts';

import { AIEngineRegistry, isMock } from '../modules/ai/engine/registry.js';
import {
  type AIEngine,
  EngineError,
  type OutputRef,
  redactEngineText,
} from '../modules/ai/engine/types.js';
import { jobSnapshotSchema } from '../modules/ai/jobs.service.js';
import { probeProvider, provisionAI } from '../modules/ai/providers.service.js';
import type { AssetStorage } from '../shared/asset-storage.js';
import { ingestAIOutput, outputFormat, outputRefSchema } from './ai-ingest.js';
import { stageAIInputs } from './ai-inputs.js';
import type { ToolConfig } from './media-tools.js';

const active = ['SUBMITTED', 'RUNNING'] as const;
const priorityQueue = (providerId: string) => 'ai-schedule:' + providerId;
const ingestFailure = 'AI_OUTPUT_INGEST_FAILED';
const knownModelFile = /\.(?:safetensors|ckpt|gguf|pt|pth|onnx|bin)$/i;
const errors = (error: unknown) =>
  error instanceof EngineError ? error.message : '生成引擎响应或对象存储操作失败';

async function claim(db: PrismaClient, provider: AIProvider) {
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${priorityQueue(provider.id)}, 0))`;
    await tx.$queryRaw`SELECT "id" FROM "ai_providers" WHERE "id" = ${provider.id}::uuid FOR UPDATE`;
    const available = await tx.aIProvider.findFirst({
      where: { id: provider.id, enabled: true, deletedAt: null, state: 'ONLINE' },
    });
    if (!available) return null;
    const worker = await tx.aIWorker.findFirst({
      where: { providerId: provider.id, state: 'ONLINE' },
      orderBy: { id: 'asc' },
    });
    if (!worker) return null;
    const count = await tx.aIGenerationJob.count({
      where: { workerId: worker.id, state: { in: [...active] } },
    });
    if (count >= worker.concurrency) return null;
    const [row] = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "ai_generation_jobs"
      WHERE "kind" = ${provider.kind}::"AIEngineKind" AND "state" = 'QUEUED'
      ORDER BY "priority" DESC, "queued_at", "id" LIMIT 1 FOR UPDATE SKIP LOCKED
    `;
    if (!row) return null;
    await tx.aIWorker.update({
      where: { id: worker.id },
      data: { runningJobs: count + 1, lastSeenAt: new Date() },
    });
    return tx.aIGenerationJob.update({
      where: { id: row.id },
      data: {
        providerId: provider.id,
        workerId: worker.id,
        state: 'SUBMITTED',
        startedAt: new Date(),
        progress: 1,
        attempt: { increment: 1 },
        externalId: randomUUID(),
      },
    });
  });
}

async function finish(
  tx: Prisma.TransactionClient,
  job: AIGenerationJob,
  state: 'SUCCEEDED' | 'FAILED' | 'CANCELED',
  message: string | null = null,
) {
  const changed = await tx.aIGenerationJob.updateMany({
    where: { id: job.id, attempt: job.attempt, state: { in: [...active] } },
    data: {
      state,
      progress: state === 'SUCCEEDED' ? 100 : job.progress,
      errorMessage: message,
      finishedAt: new Date(),
    },
  });
  if (changed.count && job.workerId)
    await tx.aIWorker.updateMany({
      where: { id: job.workerId, runningJobs: { gt: 0 } },
      data: { runningJobs: { decrement: 1 }, lastSeenAt: new Date() },
    });
}

export async function submitWithBackoff(
  engine: AIEngine,
  request: Parameters<AIEngine['submit']>[0],
  delay: (ms: number) => Promise<void> = setTimeout,
) {
  for (const milliseconds of [1000, 2000, 4000, 0]) {
    try {
      return await engine.submit(request);
    } catch (error) {
      if (!(error instanceof EngineError) || error.status !== 429 || !milliseconds) throw error;
      await delay(milliseconds);
    }
  }
  throw new Error('AI_RETRY_EXHAUSTED');
}

async function submit(
  db: PrismaClient,
  store: AssetStorage,
  engine: AIEngine,
  job: AIGenerationJob,
) {
  if (!job.externalId) return;
  const snapshot = jobSnapshotSchema.parse(job.requestJson);
  try {
    const graph =
      engine.kind === 'LOCAL_COMFY'
        ? await stageAIInputs(db, store, engine, job, snapshot.graph, snapshot.inputs)
        : snapshot.graph;
    const external = await submitWithBackoff(engine, {
      attemptId: job.externalId,
      graph,
      params: jsonObjectSchema.parse(job.paramsJson),
    });
    if (external !== job.externalId) throw new EngineError('引擎响应的任务 ID 与本次尝试不一致');
  } catch (error) {
    await db.$transaction(async (tx) => {
      const response = error instanceof EngineError ? error : null;
      // For an ambiguous transport failure, the persisted attempt id is polled instead of submitting again.
      if (response?.message.includes('timed out or is unreachable')) return;
      if (response?.issues.length)
        await tx.aIGenerationJob.update({
          where: { id: job.id },
          data: { requestJson: { ...snapshot, nodeErrors: response.issues } },
        });
      await finish(tx, job, 'FAILED', errors(error));
    });
  }
}

async function provenance(
  tx: Prisma.TransactionClient,
  provider: AIProvider,
  job: AIGenerationJob,
): Promise<StoredProvenance> {
  const snapshot = jobSnapshotSchema.parse(job.requestJson);
  const params = jsonObjectSchema.parse(job.paramsJson);
  const graph = workflowGraphSchema.safeParse(snapshot.graph).data;
  const effectiveParams = graph
    ? {
        ...params,
        nodeParams: Object.fromEntries(
          graph.nodes
            .filter(({ mode, virtual }) => mode === 'ALWAYS' && !virtual)
            .map((node) => [node.id, node.params]),
        ),
      }
    : params;
  const graphParams =
    graph?.nodes
      .filter(({ mode }) => mode === 'ALWAYS')
      .flatMap(({ params }) => Object.values(params)) ?? [];
  const names = [
    ...new Set(
      [...graphParams, ...Object.values(params)].filter(
        (value): value is string => typeof value === 'string' && value.length <= 255,
      ),
    ),
  ];
  const models = await tx.aIModel.findMany({
    where: {
      enabled: true,
      deletedAt: null,
      OR: [
        { providerId: provider.id, filename: { in: names } },
        { providerId: provider.id, vendorModelId: { in: names } },
        { providerId: null, filename: { in: names } },
      ],
    },
    select: {
      filename: true,
      vendorModelId: true,
      name: true,
      license: true,
      licenseUrl: true,
      commercialUse: true,
    },
  });
  const permitted = models.map(({ name, license, licenseUrl, commercialUse }) => ({
    name,
    license,
    licenseUrl,
    commercialUse,
  }));
  for (const name of names.filter(
    (name) =>
      knownModelFile.test(name) &&
      !models.some(({ filename, vendorModelId }) => filename === name || vendorModelId === name),
  )) {
    permitted.push({
      name: name.split(/[\\/]/).at(-1) ?? name,
      license: null,
      licenseUrl: null,
      commercialUse: false,
    });
  }
  return storedProvenanceSchema.parse({
    workflow: { id: job.workflowId, name: snapshot.workflowName, version: job.workflowVersion },
    engine: { kind: provider.kind, engineId: provider.engineId },
    models: permitted,
    inputs: snapshot.inputs,
    params: effectiveParams,
    generatedAt: new Date().toISOString(),
  });
}

async function registerOutputs(
  tx: Prisma.TransactionClient,
  provider: AIProvider,
  job: AIGenerationJob,
  references: OutputRef[],
) {
  const [current] = await tx.$queryRaw<{ cancelRequested: boolean }[]>`
    SELECT "cancel_requested" AS "cancelRequested" FROM "ai_generation_jobs"
    WHERE "id" = ${job.id}::uuid FOR UPDATE
  `;
  if (current?.cancelRequested) {
    await finish(tx, job, 'CANCELED');
    return;
  }
  if (!references.length) {
    await finish(tx, job, 'SUCCEEDED');
    return;
  }
  const origin = await provenance(tx, provider, job);
  const unique = new Map(
    references.map((ref) => [JSON.stringify([ref.filename, ref.folder, ref.scope]), ref]),
  );
  for (const raw of unique.values()) {
    const sourceRef = outputRefSchema.parse(raw);
    const type = outputFormat(sourceRef.filename)?.type;
    const mediaKind = type === 'VIDEO' || type === 'IMAGE' || type === 'AUDIO' ? type : 'FILE';
    await tx.aIGenerationOutput.create({
      data: {
        jobId: job.id,
        filename: sourceRef.filename,
        mediaKind,
        sourceRef,
        provenance: origin,
      },
    });
  }
  await tx.aIGenerationJob.update({
    where: { id: job.id },
    data: { state: 'SUBMITTED', progress: 95, errorMessage: null },
  });
}

async function monitor(
  db: PrismaClient,
  store: AssetStorage,
  registry: AIEngineRegistry,
  tools: ToolConfig,
  provider: AIProvider,
  engine: AIEngine,
  candidate: AIGenerationJob,
) {
  // The lease covers exactly one poll/ingest pass. A restart resumes the persisted attempt, not a new submit.
  return db.$transaction(
    async (tx) => {
      const [lease] = await tx.$queryRaw<{ acquired: boolean }[]>`
      SELECT pg_try_advisory_xact_lock(hashtextextended(${'ai-attempt:' + candidate.id}, 0)) AS "acquired"
    `;
      if (!lease?.acquired) return;
      const job = await tx.aIGenerationJob.findFirst({
        where: { id: candidate.id, attempt: candidate.attempt, state: { in: [...active] } },
      });
      if (!job?.externalId) return;
      if (job.errorMessage?.startsWith(ingestFailure) && !job.cancelRequested) return;
      const outputs = await tx.aIGenerationOutput.findMany({
        where: { jobId: job.id },
        orderBy: { id: 'asc' },
      });
      if (outputs.length) {
        // One output per transaction allows a later failure to leave earlier assets committed.
        const output = outputs.find((row) => !row.ingested);
        if (output) {
          try {
            await ingestAIOutput(tx, store, tools, engine, job, output);
          } catch (error) {
            await tx.aIGenerationJob.update({
              where: { id: job.id },
              data: { state: 'SUBMITTED', errorMessage: `${ingestFailure}: ${errors(error)}` },
            });
            if (job.cancelRequested) await finish(tx, job, 'CANCELED');
            return;
          }
        }
        if (outputs.every((row) => row.ingested || row.id === output?.id))
          await finish(tx, job, 'SUCCEEDED');
        return;
      }
      const expired =
        Date.now() - (job.startedAt?.valueOf() ?? Date.now()) > registry.settings.AI_JOB_TIMEOUT_MS;
      let status;
      try {
        status = await engine.poll(job.externalId);
      } catch (error) {
        if (expired) await finish(tx, job, 'FAILED', errors(error));
        return;
      }
      if (status.state === 'CANCELED' || (job.cancelRequested && status.state === 'SUCCEEDED')) {
        await finish(tx, job, 'CANCELED');
      } else if (status.state === 'FAILED') {
        await finish(tx, job, 'FAILED', redactEngineText(status.error ?? '引擎报告任务失败'));
      } else if (status.state === 'SUCCEEDED') {
        await registerOutputs(tx, provider, job, status.outputs ?? []);
      } else if (expired) {
        // A running engine keeps its slot until a terminal response. Targeted cancellation is best effort.
        if (status.state === 'RUNNING' || job.state === 'RUNNING') {
          await engine.cancel(job.externalId).catch(() => false);
          await tx.aIGenerationJob.update({
            where: { id: job.id },
            data: { errorMessage: '生成超过时限，正在等待引擎结束' },
          });
        } else {
          await finish(tx, job, 'FAILED', '等待引擎开始执行超时');
        }
      } else {
        if (status.state === 'RUNNING' && job.cancelRequested)
          await engine.cancel(job.externalId).catch(() => false);
        await tx.aIGenerationJob.update({
          where: { id: job.id },
          data: {
            state: status.state,
            progress: Math.max(
              job.progress,
              status.progress ?? (status.state === 'RUNNING' ? 20 : 5),
            ),
          },
        });
      }
    },
    { timeout: 300000, maxWait: 10000 },
  );
}

export async function tickAI(
  db: PrismaClient,
  store: AssetStorage,
  registry: AIEngineRegistry,
  tools: ToolConfig,
) {
  const providers = await db.aIProvider.findMany({ where: { deletedAt: null } });
  for (let provider of providers) {
    if (!registry.mockEnabled && isMock(provider.engineId)) continue;
    if (!provider.lastProbedAt || Date.now() - provider.lastProbedAt.valueOf() > 30000) {
      provider = await probeProvider(db, registry, provider);
    }
    let engine: AIEngine;
    try {
      engine = registry.resolve(provider);
    } catch {
      continue;
    }
    const running = await db.aIGenerationJob.findMany({
      where: { providerId: provider.id, state: { in: [...active] } },
    });
    for (const job of running) await monitor(db, store, registry, tools, provider, engine, job);
    if (provider.enabled && provider.state === 'ONLINE') {
      const job = await claim(db, provider);
      if (job) await submit(db, store, engine, job);
    }
  }
}

export async function runAIWorker(
  db: PrismaClient,
  store: AssetStorage,
  tools: ToolConfig,
  signal: AbortSignal,
) {
  const registry = new AIEngineRegistry(process.env, tools.FFMPEG_PATH);
  let provisioned = false;
  while (!signal.aborted) {
    try {
      if (!provisioned) {
        await provisionAI(db, registry);
        provisioned = true;
      }
      await tickAI(db, store, registry, tools);
    } catch (error) {
      console.warn('AI 队列暂不可用', error instanceof Error ? error.name : 'Unknown');
    }
    await setTimeout(1000, undefined, { signal }).catch(() => undefined);
  }
}
