import {
  type AIWorkflow,
  type AIWorkflowRevision,
  Prisma,
  type PrismaClient,
} from '@prisma/client';
import {
  type AIWorkflowInput,
  type AIWorkflowUpdate,
  ErrorCode,
  aiWorkflowDtoSchema,
  aiWorkflowRevisionDtoSchema,
} from '@video/contracts';

import { AppError, forbidden, notFound } from '../../shared/http.js';
import type { Principal } from '../auth/identity.js';
import { workflowScope } from './scope.js';

function dto(row: AIWorkflow) {
  return aiWorkflowDtoSchema.parse({
    ...row,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  });
}
function revisionDto(row: AIWorkflowRevision) {
  return aiWorkflowRevisionDtoSchema.parse({ ...row, createdAt: row.createdAt.toISOString() });
}

export class WorkflowsService {
  constructor(
    private readonly db: PrismaClient,
    private readonly actor: Principal,
  ) {}

  async find(db: Prisma.TransactionClient, id: string) {
    const row = await db.aIWorkflow.findFirst({ where: { ...workflowScope(this.actor), id } });
    if (!row) throw notFound();
    return row;
  }

  async list(query: {
    kind?: AIWorkflow['kind'];
    visibility?: AIWorkflow['visibility'];
    tag?: string;
    keyword?: string;
    page: number;
    pageSize: number;
    sortBy: 'name' | 'createdAt' | 'updatedAt';
    sortOrder: 'asc' | 'desc';
  }) {
    const { kind, visibility, tag, keyword, page, pageSize, sortBy, sortOrder } = query;
    const where: Prisma.AIWorkflowWhereInput = {
      ...workflowScope(this.actor),
      kind,
      visibility,
      tags: tag ? { has: tag } : undefined,
      name: keyword ? { contains: keyword, mode: 'insensitive' } : undefined,
    };
    const [rows, total] = await this.db.$transaction(
      [
        this.db.aIWorkflow.findMany({
          where,
          orderBy: [{ [sortBy]: sortOrder }, { id: 'asc' }],
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        this.db.aIWorkflow.count({ where }),
      ],
      { isolationLevel: 'RepeatableRead' },
    );
    return { items: rows.map(dto), total };
  }

  async get(id: string) {
    return dto(await this.find(this.db, id));
  }

  create(input: AIWorkflowInput) {
    return this.db.$transaction(async (tx) => {
      const { paramsTemplate, ...fields } = input;
      const row = await tx.aIWorkflow.create({
        data: {
          ...fields,
          paramsTemplate: paramsTemplate ?? undefined,
          departmentId: this.actor.user.departmentId,
          createdById: this.actor.user.id,
        },
      });
      await this.snapshot(tx, row);
      return dto(row);
    });
  }

  private async snapshot(tx: Prisma.TransactionClient, row: AIWorkflow, note?: string) {
    await tx.aIWorkflowRevision.create({
      data: {
        workflowId: row.id,
        version: row.version,
        graphJson: row.graphJson ?? {},
        paramsTemplate: row.paramsTemplate ?? undefined,
        createdById: this.actor.user.id,
        note,
      },
    });
  }

  private mutate<T>(
    id: string,
    change: (tx: Prisma.TransactionClient, row: AIWorkflow) => Promise<T>,
  ) {
    return this.db.$transaction(async (tx) => {
      await this.find(tx, id);
      await tx.$queryRaw`SELECT "id" FROM "ai_workflows" WHERE "id" = ${id}::uuid FOR UPDATE`;
      const row = await this.find(tx, id);
      if ((!this.actor.admin && row.createdById !== this.actor.user.id) || row.isBuiltin)
        throw forbidden();
      return change(tx, row);
    });
  }

  save(id: string, input: AIWorkflowUpdate) {
    return this.mutate(id, async (tx, existing) => {
      const { version, kind, paramsTemplate, ...change } = input;
      if (version !== existing.version || kind !== existing.kind)
        throw new AppError(
          409,
          ErrorCode.AI_WORKFLOW_VERSION_CONFLICT,
          '工作流版本已变化，请重新加载',
        );
      const row = await tx.aIWorkflow.update({
        where: { id },
        data: {
          ...change,
          paramsTemplate: paramsTemplate === null ? Prisma.DbNull : paramsTemplate,
          version: { increment: 1 },
        },
      });
      await this.snapshot(tx, row);
      return dto(row);
    });
  }

  remove(id: string) {
    return this.mutate(id, async (tx) => {
      await tx.aIWorkflow.update({ where: { id }, data: { deletedAt: new Date() } });
      return { affected: 1 };
    });
  }

  async duplicate(id: string) {
    const { name, kind, description, outputKind, tags, graphJson, paramsTemplate } =
      await this.get(id);
    const base = {
      name: name.slice(0, 120) + '（副本）',
      description,
      outputKind,
      tags,
      visibility: 'PRIVATE' as const,
      paramsTemplate,
    };
    return kind === 'LOCAL_COMFY'
      ? this.create({
          ...base,
          kind,
          graphJson: graphJson,
        })
      : this.create({
          ...base,
          kind,
          graphJson: graphJson,
        });
  }

  async revisions(id: string) {
    await this.find(this.db, id);
    const rows = await this.db.aIWorkflowRevision.findMany({
      where: { workflowId: id },
      orderBy: { version: 'desc' },
    });
    return rows.map(revisionDto);
  }

  rollback(id: string, current: number, target: number) {
    return this.mutate(id, async (tx, existing) => {
      if (current !== existing.version)
        throw new AppError(
          409,
          ErrorCode.AI_WORKFLOW_VERSION_CONFLICT,
          '工作流版本已变化，请重新加载',
        );
      const revision = await tx.aIWorkflowRevision.findUnique({
        where: { workflowId_version: { workflowId: id, version: target } },
      });
      if (!revision) throw notFound();
      const row = await tx.aIWorkflow.update({
        where: { id },
        data: {
          graphJson: revision.graphJson ?? {},
          paramsTemplate: revision.paramsTemplate ?? undefined,
          version: { increment: 1 },
        },
      });
      await this.snapshot(tx, row, `回滚至 v${target}`);
      return dto(row);
    });
  }
}
