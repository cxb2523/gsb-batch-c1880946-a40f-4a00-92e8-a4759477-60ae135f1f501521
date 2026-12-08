import type { Asset, Prisma, PrismaClient } from '@prisma/client';
import {
  type AssetDto,
  type AssetListQuery,
  type AssetUpdate,
  ErrorCode,
  visibleProvenanceSchema,
} from '@video/contracts';

import type { AssetStorage } from '../../shared/asset-storage.js';
import { AppError, notFound, type requestAudit } from '../../shared/http.js';
import { visibleAssets, visibleProjects } from '../../shared/visibility.js';
import type { Principal } from '../auth/identity.js';

type Audit = ReturnType<typeof requestAudit>;
type Tx = Prisma.TransactionClient;

export class AssetsService {
  constructor(
    private readonly db: PrismaClient,
    private readonly store: AssetStorage,
    private readonly actor: Principal,
  ) {}

  async dedup(checksum: string) {
    const asset = await this.db.asset.findFirst({
      where: { ...visibleAssets(this.actor), checksum, status: 'READY' },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    return asset
      ? { exists: true as const, asset: await this.dto(asset) }
      : { exists: false as const };
  }

  async list(query: AssetListQuery) {
    const { keyword, type, status, projectId, isPublic, tag, page, pageSize, sortBy, sortOrder } =
      query;
    const where: Prisma.AssetWhereInput = {
      AND: [
        visibleAssets(this.actor),
        {
          type,
          status,
          isPublic,
          tags: tag ? { has: tag } : undefined,
          projects: projectId
            ? { some: { projectId, project: visibleProjects(this.actor) } }
            : undefined,
          OR: keyword
            ? [
                { name: { contains: keyword, mode: 'insensitive' } },
                { originalName: { contains: keyword, mode: 'insensitive' } },
              ]
            : undefined,
        },
      ],
    };
    const [rows, total] = await this.db.$transaction(
      [
        this.db.asset.findMany({
          where,
          orderBy: [{ [sortBy]: sortOrder }, { id: 'asc' }],
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        this.db.asset.count({ where }),
      ],
      { isolationLevel: 'RepeatableRead' },
    );
    return { items: await Promise.all(rows.map((row) => this.dto(row))), total };
  }

  async get(id: string) {
    return this.dto(await this.find(this.db, id), true);
  }

  async status(id: string) {
    const asset = await this.find(this.db, id);
    const job = await this.db.mediaJob.findFirst({
      where: { targetType: 'ASSET', targetId: id, type: 'PROXY_TRANSCODE' },
      orderBy: { createdAt: 'desc' },
      select: { progress: true, errorMessage: true, status: true },
    });
    return {
      status: asset.status,
      progress: job?.progress ?? (asset.status === 'READY' ? 100 : 0),
      errorMessage: job?.status === 'FAILED' ? job.errorMessage : null,
    };
  }

  async update(id: string, input: AssetUpdate, audit: Audit) {
    const asset = await this.db.$transaction(async (tx) => {
      const [before] = await this.lockAssets(tx, [id]);
      if (!before) throw notFound();
      const item = await tx.asset.update({
        where: { id },
        data: {
          ...input,
          tags: input.tags && [...new Set(input.tags)],
          rightsExpiresAt: input.rightsExpiresAt
            ? new Date(input.rightsExpiresAt)
            : input.rightsExpiresAt,
        },
      });
      await this.audit(
        tx,
        audit,
        'ASSET_UPDATED',
        id,
        {
          name: before.name,
          rightsType: before.rightsType,
          tags: before.tags,
          isPublic: before.isPublic,
        },
        { name: item.name, rightsType: item.rightsType, tags: item.tags, isPublic: item.isPublic },
      );
      return item;
    });
    return this.dto(asset, true);
  }

  async addTags(ids: string[], tags: string[], audit: Audit) {
    return this.db.$transaction(async (tx) => {
      const assets = await this.lockAssets(tx, ids);
      for (const asset of assets) {
        const merged = [...new Set([...asset.tags, ...tags])];
        await tx.asset.update({ where: { id: asset.id }, data: { tags: merged } });
        await this.audit(
          tx,
          audit,
          'ASSET_TAGS_UPDATED',
          asset.id,
          { tags: asset.tags },
          { tags: merged },
        );
      }
      return { affected: assets.length };
    });
  }

  async remove(ids: string[], audit: Audit) {
    return this.db.$transaction(async (tx) => {
      const assets = await this.lockAssets(tx, ids);
      if (assets.some((item) => !['READY', 'FAILED', 'QUARANTINED'].includes(item.status))) {
        throw new AppError(409, ErrorCode.CONFLICT, '上传或处理中的素材暂不能删除');
      }
      const deletedAt = new Date();
      await tx.asset.updateMany({
        where: { id: { in: assets.map(({ id }) => id) } },
        data: { deletedAt },
      });
      for (const asset of assets) {
        await this.audit(tx, audit, 'ASSET_DELETED', asset.id, undefined, {
          deletedAt: deletedAt.toISOString(),
        });
      }
      return { affected: assets.length };
    });
  }

  async regenerate(id: string, audit: Audit) {
    return this.db.$transaction(async (tx) => {
      const [asset] = await this.lockAssets(tx, [id]);
      if (!asset) throw notFound();
      if (asset.status === 'UPLOADING' || asset.status === 'QUARANTINED') {
        throw new AppError(409, ErrorCode.ASSET_NOT_READY, '此素材尚未完成上传或已隔离');
      }
      const latest = await tx.mediaJob.findFirst({
        where: { targetType: 'ASSET', targetId: id, type: 'PROXY_TRANSCODE' },
        orderBy: { createdAt: 'desc' },
        select: { status: true, progress: true, params: true },
      });
      if (latest && (latest.status === 'QUEUED' || latest.status === 'RUNNING')) {
        return { status: asset.status, progress: latest.progress, errorMessage: null };
      }
      const params =
        latest &&
        latest.params &&
        typeof latest.params === 'object' &&
        !Array.isArray(latest.params)
          ? latest.params
          : {};
      await tx.mediaJob.create({
        data: { type: 'PROXY_TRANSCODE', targetType: 'ASSET', targetId: id, params },
      });
      await tx.asset.update({ where: { id }, data: { status: 'UPLOADED' } });
      await this.audit(tx, audit, 'ASSET_PROXY_REGENERATE', id);
      return { status: 'UPLOADED' as const, progress: 0, errorMessage: null };
    });
  }

  private async find(tx: Tx, id: string) {
    const asset = await tx.asset.findFirst({ where: { id, ...visibleAssets(this.actor) } });
    if (!asset) throw notFound();
    return asset;
  }

  private async lockAssets(tx: Tx, requested: string[]) {
    const ids = [...new Set(requested)];
    const scope = { id: { in: ids }, ...visibleAssets(this.actor) };
    const initial = await tx.asset.count({ where: scope });
    if (initial !== ids.length) throw notFound();
    await tx.$queryRaw`
      SELECT "id" FROM "assets" WHERE "id" = ANY(${ids}::uuid[]) ORDER BY "id" FOR UPDATE
    `;
    const assets = await tx.asset.findMany({ where: scope });
    if (assets.length !== ids.length) throw notFound();
    return assets;
  }

  private async audit(
    tx: Tx,
    context: Audit,
    action: string,
    id: string,
    before?: Prisma.InputJsonObject,
    after?: Prisma.InputJsonObject,
  ) {
    await tx.auditLog.create({
      data: {
        ...context,
        actorId: this.actor.user.id,
        action,
        targetType: 'Asset',
        targetId: id,
        before,
        after,
      },
    });
  }

  private async dto(asset: Asset, includeOriginal = false): Promise<AssetDto> {
    const sign = (key: string | null, filename?: string) =>
      key && asset.status === 'READY' ? this.store.signRead(key, filename) : null;
    const [proxyUrl, thumbnailUrl, posterUrl, waveformUrl, originalUrl] = await Promise.all([
      sign(asset.proxyKey),
      sign(asset.thumbnailKey),
      sign(asset.posterKey),
      sign(asset.waveformKey),
      includeOriginal ? sign(asset.storageKey, asset.originalName) : null,
    ]);
    const provenance = visibleProvenanceSchema.safeParse(asset.provenance);
    return {
      id: asset.id,
      name: asset.name,
      originalName: asset.originalName,
      type: asset.type,
      status: asset.status,
      mimeType: asset.mimeType,
      sizeBytes: asset.sizeBytes.toString(),
      checksum: asset.checksum,
      durationMs: asset.durationMs,
      width: asset.width,
      height: asset.height,
      fps: asset.fps,
      codec: asset.codec,
      bitrate: asset.bitrate,
      audioChannels: asset.audioChannels,
      sampleRate: asset.sampleRate,
      rightsType: asset.rightsType,
      rightsHolder: asset.rightsHolder,
      rightsExpiresAt: asset.rightsExpiresAt?.toISOString() ?? null,
      rightsScope: asset.rightsScope,
      capturedAt: asset.capturedAt?.toISOString() ?? null,
      location: asset.location,
      tags: asset.tags,
      isPublic: asset.isPublic,
      departmentId: asset.departmentId,
      uploadedById: asset.uploadedById,
      source: asset.source,
      provenance: provenance.success ? provenance.data : null,
      generatedByJobId: asset.generatedByJobId,
      createdAt: asset.createdAt.toISOString(),
      updatedAt: asset.updatedAt.toISOString(),
      proxyUrl,
      thumbnailUrl,
      posterUrl,
      waveformUrl,
      originalUrl,
    };
  }
}
