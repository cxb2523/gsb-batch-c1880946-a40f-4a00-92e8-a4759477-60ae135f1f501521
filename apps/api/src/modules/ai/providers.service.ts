import type { AIProvider, Prisma, PrismaClient } from '@prisma/client';
import {
  type AIModelInput,
  type AIProviderPatch,
  type AIProviderRegistration,
  ErrorCode,
  aiModelAdminDtoSchema,
  aiProviderAdminDtoSchema,
  aiWorkerAdminDtoSchema,
} from '@video/contracts';

import { AppError, notFound } from '../../shared/http.js';
import type { Principal } from '../auth/identity.js';
import { type AIEngineRegistry, isMock } from './engine/registry.js';
import { EngineError } from './engine/types.js';
import { requireAiOperator } from './scope.js';

const stamp = (value: Date | null) => value?.toISOString() ?? null;
function providerDto({ credentials, ...row }: AIProvider) {
  return aiProviderAdminDtoSchema.parse({
    ...row,
    credentialsConfigured: !!credentials,
    createdAt: stamp(row.createdAt),
    updatedAt: stamp(row.updatedAt),
    lastProbedAt: stamp(row.lastProbedAt),
  });
}

export async function provisionAI(db: PrismaClient, registry: AIEngineRegistry) {
  for (const { concurrency, refreshConnection, ...provider } of registry.configuredProviders()) {
    await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${'ai-engine:' + provider.engineId}, 0))`;
      const row = await tx.aIProvider.upsert({
        where: { engineId: provider.engineId },
        create: provider,
        update: refreshConnection
          ? { baseUrl: provider.baseUrl, credentials: provider.credentials }
          : {},
      });
      if (!row.deletedAt && !(await tx.aIWorker.count({ where: { providerId: row.id } }))) {
        await tx.aIWorker.create({ data: { name: row.name, providerId: row.id, concurrency } });
      }
    });
  }
}

export class ProvidersService {
  constructor(
    private readonly db: PrismaClient,
    private readonly registry: AIEngineRegistry,
    private readonly actor: Principal,
  ) {}

  private async provider(id: string) {
    requireAiOperator(this.actor);
    const row = await this.db.aIProvider.findFirst({ where: { id, deletedAt: null } });
    if (!row) throw notFound();
    return row;
  }

  async list() {
    requireAiOperator(this.actor);
    return (
      await this.db.aIProvider.findMany({
        where: { deletedAt: null },
        orderBy: { createdAt: 'asc' },
      })
    ).map(providerDto);
  }

  async catalog() {
    const providers = await this.db.aIProvider.findMany({
      where: { kind: 'LOCAL_COMFY', deletedAt: null, enabled: true },
      orderBy: [{ state: 'asc' }, { createdAt: 'asc' }],
    });
    for (const row of providers) {
      try {
        return await this.registry.resolve(row).nodeTypes();
      } catch {
        /* Try another configured engine. */
      }
    }
    const fallback = this.registry.fallbackNodeTypes();
    if (fallback && providers.length === 0) return fallback;
    throw new AppError(
      503,
      ErrorCode.AI_PROVIDER_UNAVAILABLE,
      '目前没有可用的节点目录，请检查已配置的引擎',
    );
  }

  async create(input: AIProviderRegistration) {
    requireAiOperator(this.actor);
    const { concurrency, capabilities, ...provider } = input;
    if (isMock(provider.engineId) || provider.kind !== 'LOCAL_COMFY')
      throw new AppError(
        501,
        ErrorCode.AI_FEATURE_NOT_IMPLEMENTED,
        '真实厂商适配器即将支持，Mock 通过环境变量启用',
      );
    try {
      this.registry.validateEndpoint(provider.baseUrl);
    } catch {
      throw new AppError(400, ErrorCode.VALIDATION_FAILED, '引擎地址不在服务端许可清单内');
    }
    const row = await this.db.aIProvider.create({
      data: {
        ...provider,
        capabilities: capabilities ?? undefined,
        credentials: this.registry.configuredCredential(),
        workers: { create: { name: provider.name, concurrency } },
      },
    });
    return providerDto(row);
  }

  async patch(id: string, input: AIProviderPatch) {
    const current = await this.provider(id);
    const { concurrency, capabilities, ...data } = input;
    if (data.baseUrl && !isMock(current.engineId)) {
      try {
        this.registry.validateEndpoint(data.baseUrl);
      } catch {
        throw new AppError(400, ErrorCode.VALIDATION_FAILED, '引擎地址不在服务端许可清单内');
      }
    }
    if (data.baseUrl && isMock(current.engineId))
      throw new AppError(400, ErrorCode.VALIDATION_FAILED, '开发替身没有外部地址');
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "ai_providers" WHERE "id" = ${id}::uuid FOR UPDATE`;
      if (
        data.baseUrl &&
        (await tx.aIGenerationJob.count({
          where: { providerId: id, state: { in: ['SUBMITTED', 'RUNNING'] } },
        }))
      )
        throw new AppError(409, ErrorCode.CONFLICT, '当前引擎仍有任务在运行');
      if (concurrency) {
        const limit = await tx.aIWorker.aggregate({
          where: { providerId: id },
          _max: { runningJobs: true },
        });
        if ((limit._max.runningJobs ?? 0) > concurrency)
          throw new AppError(409, ErrorCode.CONFLICT, '不能把并发上限降到运行中任务数以下');
        await tx.aIWorker.updateMany({ where: { providerId: id }, data: { concurrency } });
      }
      const row = await tx.aIProvider.update({
        where: { id },
        data: {
          ...data,
          capabilities: capabilities ?? undefined,
          state:
            data.enabled === false
              ? 'DISABLED'
              : data.enabled === true || data.baseUrl
                ? 'OFFLINE'
                : undefined,
        },
      });
      return providerDto(row);
    });
  }

  async remove(id: string) {
    await this.provider(id);
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "ai_providers" WHERE "id" = ${id}::uuid FOR UPDATE`;
      if (
        await tx.aIGenerationJob.count({
          where: { providerId: id, state: { in: ['QUEUED', 'SUBMITTED', 'RUNNING'] } },
        })
      )
        throw new AppError(409, ErrorCode.CONFLICT, '引擎有未结束任务，需先处理队列');
      await tx.aIProvider.update({
        where: { id },
        data: { deletedAt: new Date(), enabled: false, state: 'DISABLED' },
      });
      return { affected: 1 };
    });
  }

  async probe(id: string) {
    const row = await this.provider(id);
    return providerDto(await probeProvider(this.db, this.registry, row));
  }

  async engineModels(id: string) {
    return this.registry.resolve(await this.provider(id)).models();
  }

  async syncModels(id: string) {
    const inventory = await this.engineModels(id);
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "ai_providers" WHERE "id" = ${id}::uuid FOR UPDATE`;
      const existing = await tx.aIModel.findMany({
        where: { providerId: id, deletedAt: null },
        select: { category: true, filename: true },
      });
      const keys = new Set(
        existing.map(({ category, filename }) => JSON.stringify([category, filename])),
      );
      const missing = inventory.filter(
        ({ category, filename }) => !keys.has(JSON.stringify([category, filename])),
      );
      const result = await tx.aIModel.createMany({
        data: missing.map(({ category, filename }) => ({
          name: filename.slice(0, 128),
          category: category.slice(0, 32),
          filename: filename.slice(0, 255),
          providerId: id,
          source: 'comfy-inventory',
          commercialUse: false,
        })),
      });
      return { affected: result.count };
    });
  }

  async models() {
    requireAiOperator(this.actor);
    const rows = await this.db.aIModel.findMany({
      where: { deletedAt: null },
      orderBy: { name: 'asc' },
    });
    return rows.map((row) =>
      aiModelAdminDtoSchema.parse({
        ...row,
        sizeBytes: row.sizeBytes?.toString() ?? null,
        createdAt: stamp(row.createdAt),
        updatedAt: stamp(row.updatedAt),
      }),
    );
  }

  async saveModel(id: string | null, input: Partial<AIModelInput>) {
    requireAiOperator(this.actor);
    const { sizeBytes, ...fields } = input;
    const size =
      sizeBytes === undefined ? undefined : sizeBytes === null ? null : BigInt(sizeBytes);
    if (input.providerId) await this.provider(input.providerId);
    if (
      id &&
      !(await this.db.aIModel.findFirst({ where: { id, deletedAt: null }, select: { id: true } }))
    )
      throw notFound();
    const row = id
      ? await this.db.aIModel.update({ where: { id }, data: { ...fields, sizeBytes: size } })
      : await this.db.aIModel.create({
          data: {
            ...fields,
            name: fields.name ?? '',
            category: fields.category ?? '',
            source: fields.source ?? '',
            sizeBytes: size,
          },
        });
    return aiModelAdminDtoSchema.parse({
      ...row,
      sizeBytes: row.sizeBytes?.toString() ?? null,
      createdAt: stamp(row.createdAt),
      updatedAt: stamp(row.updatedAt),
    });
  }

  async removeModel(id: string) {
    requireAiOperator(this.actor);
    const result = await this.db.aIModel.updateMany({
      where: { id, deletedAt: null },
      data: { deletedAt: new Date(), enabled: false },
    });
    if (!result.count) throw notFound();
    return { affected: result.count };
  }
}

export async function probeProvider(db: PrismaClient, registry: AIEngineRegistry, row: AIProvider) {
  const at = new Date();
  let result: Prisma.AIProviderUpdateManyMutationInput = { state: 'DISABLED', lastProbedAt: at };
  if (row.enabled) {
    try {
      const health = await registry.resolve(row).probe();
      result = {
        state: 'ONLINE',
        lastProbedAt: at,
        lastError: null,
        gpuInfo: { devices: health.devices },
      };
    } catch (error) {
      result = {
        state: 'OFFLINE',
        lastProbedAt: at,
        lastError: error instanceof EngineError ? error.message : '引擎健康响应无效',
      };
    }
  }
  return db.$transaction(async (tx) => {
    const changed = await tx.aIProvider.updateMany({
      where: { id: row.id, updatedAt: row.updatedAt, deletedAt: null },
      data: result,
    });
    if (changed.count)
      await tx.aIWorker.updateMany({
        where: { providerId: row.id },
        data: { state: result.state, lastSeenAt: at, gpuInfo: result.gpuInfo },
      });
    return tx.aIProvider.findUniqueOrThrow({ where: { id: row.id } });
  });
}

export function workerDto(row: Prisma.AIWorkerGetPayload<object>) {
  return aiWorkerAdminDtoSchema.parse({
    ...row,
    createdAt: stamp(row.createdAt),
    updatedAt: stamp(row.updatedAt),
    lastSeenAt: stamp(row.lastSeenAt),
  });
}
