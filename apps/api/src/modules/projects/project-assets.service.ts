import type { Prisma, PrismaClient, ProjectAsset } from '@prisma/client';
import {
  ErrorCode,
  type ProjectAssetItem,
  type ProjectAssetListQuery,
  type ProjectAssetPatch,
} from '@video/contracts';

import type { AssetStorage } from '../../shared/asset-storage.js';
import { AppError, type requestAudit } from '../../shared/http.js';
import { visibleAssets, visibleProjects } from '../../shared/visibility.js';
import type { Principal } from '../auth/identity.js';
import { projectNotFound } from './projects.service.js';

type Tx = Prisma.TransactionClient;
type Audit = ReturnType<typeof requestAudit>;
const assetNotFound = () => new AppError(404, ErrorCode.ASSET_NOT_FOUND, '项目素材不可用');

function marks({ selection, rating, bin, note }: ProjectAsset) {
  return { selection, rating, bin, note };
}

export class ProjectAssetsService {
  constructor(
    private readonly db: PrismaClient,
    private readonly store: AssetStorage,
    private readonly actor: Principal,
    private readonly projectId: string,
  ) {}

  private readyAssets(): Prisma.AssetWhereInput {
    return { ...visibleAssets(this.actor), status: 'READY' };
  }

  private scope(): Prisma.ProjectAssetWhereInput {
    return { projectId: this.projectId, asset: this.readyAssets() };
  }

  private async project(tx: Tx) {
    const project = await tx.project.findFirst({
      where: { ...visibleProjects(this.actor), id: this.projectId },
      select: { status: true },
    });
    if (!project) throw projectNotFound();
    return project;
  }

  private read<T>(operation: (tx: Tx) => Promise<T>) {
    return this.db.$transaction(
      async (tx) => {
        await this.project(tx);
        return operation(tx);
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  private mutate<T>(operation: (tx: Tx) => Promise<T>) {
    return this.db.$transaction(
      async (tx) => {
        await this.project(tx);
        await tx.$queryRaw`SELECT "id" FROM "projects" WHERE "id" = ${this.projectId}::uuid FOR UPDATE`;
        const project = await this.project(tx);
        if (project.status === 'ARCHIVED') {
          throw new AppError(409, ErrorCode.PROJECT_STATUS_INVALID, '归档项目只能查看');
        }
        return operation(tx);
      },
      { timeout: 20000 },
    );
  }

  private async lockAssets(tx: Tx, ids: string[]) {
    const where = { ...this.readyAssets(), id: { in: ids } };
    if ((await tx.asset.count({ where })) !== ids.length) throw assetNotFound();
    await tx.$queryRaw`
      SELECT "id" FROM "assets" WHERE "id" = ANY(${ids}::uuid[]) ORDER BY "id" FOR SHARE
    `;
    if ((await tx.asset.count({ where })) !== ids.length) throw assetNotFound();
  }

  private audit(
    action: string,
    entry: ProjectAsset,
    audit: Audit,
    before?: ReturnType<typeof marks>,
    after?: ReturnType<typeof marks>,
  ) {
    const context = { projectId: entry.projectId, assetId: entry.assetId };
    return {
      ...audit,
      action,
      actorId: this.actor.user.id,
      targetType: 'ProjectAsset',
      targetId: entry.id,
      before: before && { ...context, ...before },
      after: after && { ...context, ...after },
    };
  }

  async list({
    selection,
    bin,
    rating,
    tag,
    keyword,
    page,
    pageSize,
    sortOrder,
  }: ProjectAssetListQuery) {
    const [rows, total] = await this.read(async (tx) => {
      const where: Prisma.ProjectAssetWhereInput = {
        projectId: this.projectId,
        selection,
        bin,
        rating,
        asset: {
          AND: [
            this.readyAssets(),
            {
              tags: tag ? { has: tag } : undefined,
              OR: keyword
                ? [
                    { name: { contains: keyword, mode: 'insensitive' } },
                    { originalName: { contains: keyword, mode: 'insensitive' } },
                  ]
                : undefined,
            },
          ],
        },
      };
      const rows = await tx.projectAsset.findMany({
        where,
        orderBy: [{ createdAt: sortOrder }, { id: 'asc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          asset: {
            select: { name: true, type: true, tags: true, durationMs: true, thumbnailKey: true },
          },
        },
      });
      return [rows, await tx.projectAsset.count({ where })] as const;
    });
    const items = await Promise.all(
      rows.map(async ({ asset, ...entry }): Promise<ProjectAssetItem> => {
        const { thumbnailKey, ...summary } = asset;
        return {
          ...entry,
          createdAt: entry.createdAt.toISOString(),
          updatedAt: entry.updatedAt.toISOString(),
          asset: {
            ...summary,
            thumbnailUrl: thumbnailKey ? await this.store.signRead(thumbnailKey) : null,
          },
        };
      }),
    );
    return { items, total };
  }

  async preview(assetId: string) {
    const row = await this.read((tx) =>
      tx.projectAsset.findFirst({
        where: { ...this.scope(), assetId },
        select: { asset: { select: { proxyKey: true, posterKey: true } } },
      }),
    );
    if (!row) throw assetNotFound();
    const [proxyUrl, posterUrl] = await Promise.all([
      row.asset.proxyKey ? this.store.signRead(row.asset.proxyKey) : null,
      row.asset.posterKey ? this.store.signRead(row.asset.posterKey) : null,
    ]);
    return { proxyUrl, posterUrl };
  }

  progress() {
    return this.read(async (tx) => {
      const rows = await tx.projectAsset.groupBy({
        by: ['selection'],
        where: this.scope(),
        _count: { _all: true },
      });
      const counts = new Map(rows.map((row) => [row.selection, row._count._all]));
      const picked = counts.get('PICKED') ?? 0;
      const rejected = counts.get('REJECTED') ?? 0;
      return {
        total: picked + rejected + (counts.get('UNMARKED') ?? 0),
        marked: picked + rejected,
        picked,
        rejected,
      };
    });
  }

  bins() {
    return this.read(async (tx) => {
      const rows = await tx.projectAsset.groupBy({
        by: ['bin'],
        where: { ...this.scope(), bin: { not: null } },
        _count: { _all: true },
        orderBy: { bin: 'asc' },
      });
      return rows.flatMap(({ bin, _count }) => (bin ? [{ bin, count: _count._all }] : []));
    });
  }

  add(assetIds: string[], audit: Audit) {
    const ids = [...new Set(assetIds)];
    return this.mutate(async (tx) => {
      await this.lockAssets(tx, ids);
      const added = await tx.projectAsset.createManyAndReturn({
        data: ids.map((assetId) => ({
          projectId: this.projectId,
          assetId,
          addedById: this.actor.user.id,
        })),
        skipDuplicates: true,
      });
      if (added.length)
        await tx.auditLog.createMany({
          data: added.map((entry) =>
            this.audit('PROJECT_ASSET_ADDED', entry, audit, undefined, marks(entry)),
          ),
        });
      return { affected: added.length };
    });
  }

  update(items: ProjectAssetPatch[], audit: Audit) {
    return this.mutate(async (tx) => {
      const ids = items.map((item) => item.assetId);
      const rows = await tx.projectAsset.findMany({
        where: { ...this.scope(), assetId: { in: ids } },
      });
      if (rows.length !== ids.length) throw assetNotFound();
      await this.lockAssets(tx, ids);
      const patches = new Map(items.map(({ assetId, ...patch }) => [assetId, patch]));
      const logs: Prisma.AuditLogCreateManyInput[] = [];
      for (const row of rows) {
        const patch = patches.get(row.assetId);
        if (
          !patch ||
          Object.entries(patch).every(
            ([field, value]) => row[field as keyof typeof patch] === value,
          )
        )
          continue;
        const updated = await tx.projectAsset.update({ where: { id: row.id }, data: patch });
        logs.push(this.audit('PROJECT_ASSET_SORTED', updated, audit, marks(row), marks(updated)));
      }
      if (logs.length) await tx.auditLog.createMany({ data: logs });
      return { affected: logs.length };
    });
  }

  remove(assetId: string, audit: Audit) {
    return this.mutate(async (tx) => {
      const row = await tx.projectAsset.findFirst({ where: { ...this.scope(), assetId } });
      if (!row) throw assetNotFound();
      await this.lockAssets(tx, [assetId]);
      await tx.projectAsset.delete({ where: { id: row.id } });
      await tx.auditLog.create({
        data: this.audit('PROJECT_ASSET_REMOVED', row, audit, marks(row)),
      });
      return { affected: 1 };
    });
  }
}
