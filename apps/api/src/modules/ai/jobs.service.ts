import type { AIGenerationJob, AIGenerationOutput, Prisma, PrismaClient } from '@prisma/client';
import {
  type AIRunInput,
  ErrorCode,
  type JsonValue,
  aiGenerationJobDtoSchema,
  aiGenerationOutputDtoSchema,
  aiNodeIssueSchema,
  idSchema,
  jsonObjectSchema,
  visibleProvenanceSchema,
  workflowGraphSchema,
} from '@video/contracts';
import { z } from 'zod';

import type { AssetStorage } from '../../shared/asset-storage.js';
import { AppError, forbidden, notFound } from '../../shared/http.js';
import { visibleAssets } from '../../shared/visibility.js';
import type { Principal } from '../auth/identity.js';
import { isMock, workflowImagePorts } from './engine/registry.js';
import { aiOperator, jobScope, workflowScope } from './scope.js';
import { workerDto } from './providers.service.js';

export const inFlight = ['QUEUED', 'SUBMITTED', 'RUNNING'] as const;
const priorities = ['LOW', 'NORMAL', 'HIGH'] as const;
export const jobSnapshotSchema = z.object({
  workflowName: z.string(),
  graph: z.union([workflowGraphSchema, jsonObjectSchema]),
  inputs: z.array(z.object({ assetId: idSchema, role: z.string().min(1).max(128) })),
  nodeErrors: z.array(aiNodeIssueSchema).optional(),
});
const inputReferences = z
  .array(z.object({ assetId: idSchema, role: z.string().min(1).max(128) }))
  .max(20);
const iso = (value: Date | null) => value?.toISOString() ?? null;
const jobDto = (row: AIGenerationJob) =>
  aiGenerationJobDtoSchema.parse({
    ...row,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
    queuedAt: iso(row.queuedAt),
    startedAt: iso(row.startedAt),
    finishedAt: iso(row.finishedAt),
  });
const outputDto = (row: AIGenerationOutput) =>
  aiGenerationOutputDtoSchema.parse({
    ...row,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
    ingestedAt: iso(row.ingestedAt),
    sizeBytes: row.sizeBytes?.toString() ?? null,
  });

export async function quota(tx: Prisma.TransactionClient, actorId: string) {
  await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${'ai-user:' + actorId}, 0))`;
  if (
    (await tx.aIGenerationJob.count({
      where: { createdById: actorId, state: { in: [...inFlight] } },
    })) >= 2
  )
    throw new AppError(429, ErrorCode.AI_QUOTA_EXCEEDED, '每人最多两个未完成的生成任务');
}

export class JobsService {
  constructor(
    private readonly db: PrismaClient,
    private readonly store: AssetStorage,
    private readonly actor: Principal,
    private readonly mockEnabled: boolean,
  ) {}

  private async visible(id: string, tx: Prisma.TransactionClient = this.db) {
    const row = await tx.aIGenerationJob.findFirst({ where: { ...jobScope(this.actor), id } });
    if (!row) throw notFound();
    return row;
  }

  private async owned(id: string, tx: Prisma.TransactionClient) {
    const row = await this.visible(id, tx);
    if (row.createdById !== this.actor.user.id && !this.actor.admin) throw forbidden();
    return row;
  }

  private async position(row: AIGenerationJob) {
    if (row.state !== 'QUEUED') return null;
    const earlier = await this.db.aIGenerationJob.count({
      where: {
        kind: row.kind,
        state: 'QUEUED',
        OR: [
          { priority: { in: priorities.slice(priorities.indexOf(row.priority) + 1) } },
          { priority: row.priority, queuedAt: { lt: row.queuedAt } },
          { priority: row.priority, queuedAt: row.queuedAt, id: { lt: row.id } },
        ],
      },
    });
    return earlier + 1;
  }

  async outputs(id: string) {
    await this.visible(id);
    const rows = await this.db.aIGenerationOutput.findMany({
      where: { jobId: id, OR: [{ assetId: null }, { asset: visibleAssets(this.actor) }] },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map(outputDto);
  }

  async detail(id: string) {
    const row = await this.visible(id);
    const [outputs, position] = await Promise.all([this.outputs(id), this.position(row)]);
    return {
      ...jobDto(row),
      outputs,
      position,
      nodeErrors: jobSnapshotSchema.safeParse(row.requestJson).data?.nodeErrors ?? [],
    };
  }

  async submit(input: AIRunInput) {
    const id = await this.db.$transaction(async (tx) => {
      await quota(tx, this.actor.user.id);
      const workflow = await tx.aIWorkflow.findFirst({
        where: { ...workflowScope(this.actor), id: input.workflowId },
      });
      if (!workflow) throw notFound();
      const revision = await tx.aIWorkflowRevision.findUnique({
        where: { workflowId_version: { workflowId: workflow.id, version: input.workflowVersion } },
      });
      if (!revision)
        throw new AppError(
          409,
          ErrorCode.AI_WORKFLOW_VERSION_CONFLICT,
          '运行的工作流版本不存在，请刷新',
        );
      const ready = await tx.aIProvider.findMany({
        where: { kind: workflow.kind, enabled: true, deletedAt: null },
        select: { engineId: true },
      });
      if (
        !ready.some(
          ({ engineId }) =>
            (this.mockEnabled || !isMock(engineId)) &&
            (workflow.kind === 'LOCAL_COMFY' || isMock(engineId)),
        )
      )
        throw new AppError(503, ErrorCode.AI_PROVIDER_UNAVAILABLE, '当前没有配置可用的引擎');
      const parsed = inputReferences.safeParse(input.params.inputs ?? []);
      if (!parsed.success)
        throw new AppError(400, ErrorCode.AI_WORKFLOW_INVALID, '工作流素材引用无效');
      if (input.priority === 'HIGH' && !this.actor.admin) throw forbidden();
      let graph = revision.graphJson;
      let inputs = parsed.data;
      if (workflow.kind === 'LOCAL_COMFY') {
        const base = workflowGraphSchema.parse(graph);
        const edits = z.record(jsonObjectSchema).safeParse(input.params.nodeParams ?? {});
        if (
          !edits.success ||
          Object.keys(edits.data).some((id) => !base.nodes.some((node) => node.id === id))
        )
          throw new AppError(400, ErrorCode.AI_WORKFLOW_INVALID, '运行参数引用了未知节点');
        const nodes = base.nodes.map((node) => ({
          ...node,
          params: { ...node.params, ...edits.data[node.id] },
        }));
        const snapshot = { ...base, nodes };
        graph = snapshot;
        inputs = workflowImagePorts(snapshot).map(({ node, name, role }) => {
          const asset = idSchema.safeParse(
            parsed.data.find((binding) => binding.role === role)?.assetId ?? node.params[name],
          );
          if (!asset.success)
            throw new AppError(
              400,
              ErrorCode.AI_WORKFLOW_INVALID,
              '图片输入仅接受素材库中的图片 ID',
            );
          return { assetId: asset.data, role };
        });
        if (parsed.data.some(({ role }) => !inputs.some((item) => item.role === role)))
          throw new AppError(
            501,
            ErrorCode.AI_FEATURE_NOT_IMPLEMENTED,
            '当前仅支持绑定图片素材，其他输入类型即将支持',
          );
      }
      const ids = [...new Set(inputs.map(({ assetId }) => assetId))];
      if (
        ids.length &&
        (await tx.asset.count({
          where: {
            ...visibleAssets(this.actor),
            id: { in: ids },
            status: 'READY',
            type: workflow.kind === 'LOCAL_COMFY' ? 'IMAGE' : undefined,
          },
        })) !== ids.length
      )
        throw new AppError(404, ErrorCode.ASSET_NOT_FOUND, '有无法使用的输入素材');
      const requestJson = jobSnapshotSchema.parse({ workflowName: workflow.name, graph, inputs });
      const row = await tx.aIGenerationJob.create({
        data: {
          workflowId: workflow.id,
          workflowVersion: revision.version,
          kind: workflow.kind,
          priority: input.priority,
          requestJson,
          paramsJson: input.params,
          createdById: this.actor.user.id,
          departmentId: this.actor.user.departmentId,
        },
      });
      return row.id;
    });
    return this.detail(id);
  }

  async list(query: {
    state?: AIGenerationJob['state'];
    kind?: AIGenerationJob['kind'];
    workflowId?: string;
    page: number;
    pageSize: number;
  }) {
    const { state, kind, workflowId, page, pageSize } = query;
    const where = { ...jobScope(this.actor), state, kind, workflowId };
    const [rows, total] = await this.db.$transaction(
      [
        this.db.aIGenerationJob.findMany({
          where,
          orderBy: [{ queuedAt: 'desc' }, { id: 'desc' }],
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        this.db.aIGenerationJob.count({ where }),
      ],
      { isolationLevel: 'RepeatableRead' },
    );
    return { items: rows.map(jobDto), total };
  }

  async cancel(id: string) {
    await this.db.$transaction(async (tx) => {
      await this.owned(id, tx);
      await tx.$queryRaw`SELECT "id" FROM "ai_generation_jobs" WHERE "id" = ${id}::uuid FOR UPDATE`;
      const row = await this.owned(id, tx);
      if (await tx.aIGenerationOutput.count({ where: { jobId: id } }))
        throw new AppError(
          409,
          ErrorCode.AI_JOB_STATUS_INVALID,
          '引擎已生成结果，产出正在回填或已就绪',
        );
      const queued = await tx.aIGenerationJob.updateMany({
        where: { id, state: 'QUEUED' },
        data: {
          state: 'CANCELED',
          cancelRequested: true,
          finishedAt: new Date(),
        },
      });
      if (queued.count) return;
      const active = await tx.aIGenerationJob.updateMany({
        where: { id, state: { in: ['RUNNING', 'SUBMITTED'] } },
        data: { cancelRequested: true },
      });
      if (!active.count && row.state !== 'CANCELED')
        throw new AppError(409, ErrorCode.AI_JOB_STATUS_INVALID, '已结束的任务无法取消');
    });
    return this.detail(id);
  }

  async retry(id: string) {
    await this.db.$transaction(async (tx) => {
      const row = await this.owned(id, tx);
      await quota(tx, row.createdById);
      if (await tx.aIGenerationOutput.count({ where: { jobId: id } }))
        throw new AppError(
          409,
          ErrorCode.AI_JOB_STATUS_INVALID,
          '已有产出记录，请从产出列表重试回填',
        );
      const snapshot = jobSnapshotSchema.parse(row.requestJson);
      const result = await tx.aIGenerationJob.updateMany({
        where: { id, state: { in: ['FAILED', 'CANCELED'] } },
        data: {
          requestJson: { ...snapshot, nodeErrors: [] },
          state: 'QUEUED',
          externalId: null,
          providerId: null,
          workerId: null,
          errorMessage: null,
          progress: 0,
          queuedAt: new Date(),
          startedAt: null,
          finishedAt: null,
          cancelRequested: false,
        },
      });
      if (!result.count)
        throw new AppError(409, ErrorCode.AI_JOB_STATUS_INVALID, '只能重试失败或已取消的任务');
    });
    return this.detail(id);
  }

  private async output(id: string) {
    const row = await this.db.aIGenerationOutput.findFirst({
      where: {
        id,
        OR: [{ assetId: null, job: jobScope(this.actor) }, { asset: visibleAssets(this.actor) }],
      },
      include: {
        asset: { select: { status: true, proxyKey: true, storageKey: true, originalName: true } },
      },
    });
    if (!row) throw notFound();
    return row;
  }

  async ingest(id: string) {
    const row = await this.output(id);
    await this.owned(row.jobId, this.db);
    if (!row.ingested) {
      const changed = await this.db.aIGenerationJob.updateMany({
        where: { id: row.jobId, state: 'SUBMITTED', cancelRequested: false },
        data: { errorMessage: null },
      });
      if (!changed.count)
        throw new AppError(409, ErrorCode.AI_JOB_STATUS_INVALID, '此产出当前不能重试');
    }
    return outputDto(row);
  }

  async provenance(id: string) {
    return visibleProvenanceSchema.parse((await this.output(id)).provenance);
  }

  async preview(id: string) {
    const { asset } = await this.output(id);
    return {
      url:
        asset?.status === 'READY' && asset.proxyKey
          ? await this.store.signRead(asset.proxyKey)
          : null,
      downloadUrl:
        asset?.status === 'READY'
          ? await this.store.signRead(asset.storageKey, asset.originalName)
          : null,
      status: asset?.status ?? null,
    };
  }

  async queue() {
    const rows = await this.db.aIProvider.findMany({
      where: { deletedAt: null },
      include: { workers: true },
    });
    const providers = rows.filter((row) => this.mockEnabled || !isMock(row.engineId));
    const [queued, running, first] = await this.db.$transaction([
      this.db.aIGenerationJob.count({ where: { state: 'QUEUED' } }),
      this.db.aIGenerationJob.count({ where: { state: { in: ['SUBMITTED', 'RUNNING'] } } }),
      this.db.aIGenerationJob.findFirst({
        where: { createdById: this.actor.user.id, state: 'QUEUED' },
        orderBy: [{ priority: 'desc' }, { queuedAt: 'asc' }],
      }),
    ]);
    const grouped = new Map<
      string,
      { kind: AIGenerationJob['kind']; state: AIProviderState; count: number }
    >();
    for (const { kind, state } of providers) {
      const key = kind + state;
      grouped.set(key, { kind, state, count: (grouped.get(key)?.count ?? 0) + 1 });
    }
    const workers = providers.flatMap((row) => row.workers);
    return {
      queued,
      running,
      position: first ? await this.position(first) : null,
      warning: queued >= 50,
      engineStates: [...grouped.values()],
      workers: aiOperator(this.actor) ? workers.map(workerDto) : [],
      capacity: workers
        .filter(({ state }) => state === 'ONLINE')
        .reduce((sum, worker) => sum + worker.concurrency, 0),
      mockActive: providers.some((row) => isMock(row.engineId) && row.enabled),
    };
  }

  async stats() {
    const stats = await this.db.aIGenerationJob.groupBy({
      by: ['state'],
      where: jobScope(this.actor),
      _count: true,
    });
    const count = (state: AIGenerationJob['state']) =>
      stats.find((row) => row.state === state)?._count ?? 0;
    return { succeeded: count('SUCCEEDED'), failed: count('FAILED'), canceled: count('CANCELED') };
  }
}
type AIProviderState = 'ONLINE' | 'DEGRADED' | 'OFFLINE' | 'DISABLED';
export type JobJson = Record<string, JsonValue>;
