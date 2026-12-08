import type { Prisma, PrismaClient, VersionSnapshot, VideoVersion } from '@prisma/client';
import {
  type EditorAssetsFilter,
  ErrorCode,
  type SaveTimelineInput,
  type Timeline,
  type VersionDto,
  emptyEditorTimeline,
  timelineSchema,
} from '@video/contracts';

import type { AssetStorage } from '../../shared/asset-storage.js';
import { AppError } from '../../shared/http.js';
import { supersedeVersionMasters, timelineHash } from '../../shared/master-state.js';
import { visibleAssets, visibleProjects } from '../../shared/visibility.js';
import type { Principal } from '../auth/identity.js';
import { assertPickedTimelineAssets } from '../projects/picked-assets.js';
import { projectNotFound } from '../projects/projects.service.js';
import { validateEditorTimeline } from './timeline-validation.js';

type Tx = Prisma.TransactionClient;
const twoMinutes = 120000;
const versionMissing = () => new AppError(404, ErrorCode.VERSION_NOT_FOUND, '版本不存在');
const locked = () => new AppError(409, ErrorCode.VERSION_LOCKED, '当前版本已锁定，无法修改');
const versionConflict = () =>
  new AppError(409, ErrorCode.TIMELINE_CONFLICT, '版本已更新，请对比后再保存');

function versionHeader(version: VideoVersion) {
  const { id, projectId, versionNo, status, title, updatedAt, productionStage } = version;
  return {
    id,
    projectId,
    versionNo,
    status,
    title,
    updatedAt: updatedAt.toISOString(),
    productionStage,
  };
}

function snapshotHeader(snapshot: Omit<VersionSnapshot, 'timeline'>) {
  return { ...snapshot, createdAt: snapshot.createdAt.toISOString() };
}

function clipIdentity(timeline: Timeline) {
  return new Map(
    timeline.tracks.flatMap((track) =>
      track.clips.map((clip) => [clip.ref, 'assetId' in clip ? clip.assetId : null] as const),
    ),
  );
}

export class VersionsService {
  constructor(
    private readonly db: PrismaClient,
    private readonly store: AssetStorage,
    private readonly actor: Principal,
  ) {}

  private async project(tx: Tx, id: string) {
    const project = await tx.project.findFirst({
      where: { ...visibleProjects(this.actor), id },
      select: { status: true },
    });
    if (!project) throw projectNotFound();
    return project;
  }

  private async lockProject(tx: Tx, id: string) {
    await this.project(tx, id);
    await tx.$queryRaw`SELECT "id" FROM "projects" WHERE "id" = ${id}::uuid FOR UPDATE`;
    if ((await this.project(tx, id)).status === 'ARCHIVED') throw locked();
  }

  async find(tx: Tx, id: string) {
    const version = await tx.videoVersion.findFirst({
      where: { id, deletedAt: null, project: visibleProjects(this.actor) },
    });
    if (!version) throw versionMissing();
    return version;
  }

  transact<T>(id: string, operation: (tx: Tx, version: VideoVersion) => Promise<T>) {
    return this.db.$transaction(
      async (tx) => {
        const initial = await this.find(tx, id);
        await this.lockProject(tx, initial.projectId);
        await tx.$queryRaw`SELECT "id" FROM "video_versions" WHERE "id" = ${id}::uuid FOR UPDATE`;
        const current = await this.find(tx, id);
        return operation(tx, current);
      },
      { timeout: 15000 },
    );
  }

  edit<T>(id: string, operation: (tx: Tx, version: VideoVersion) => Promise<T>) {
    return this.transact(id, (tx, version) => {
      if (
        version.lockedAt ||
        version.status !== 'IN_PROGRESS' ||
        version.productionStage === 'INTERNAL_REVIEW' ||
        version.productionStage === 'APPROVING'
      )
        throw locked();
      return operation(tx, version);
    });
  }

  async list(projectId: string) {
    await this.project(this.db, projectId);
    const rows = await this.db.videoVersion.findMany({
      where: { projectId, deletedAt: null, project: visibleProjects(this.actor) },
      orderBy: { versionNo: 'desc' },
    });
    return rows.map(versionHeader);
  }

  create(projectId: string, title: string) {
    return this.db.$transaction(async (tx) => {
      await this.lockProject(tx, projectId);
      const { _max } = await tx.videoVersion.aggregate({
        where: { projectId },
        _max: { versionNo: true },
      });
      const row = await tx.videoVersion.create({
        data: {
          projectId,
          versionNo: (_max.versionNo ?? 0) + 1,
          title,
          createdById: this.actor.user.id,
          cutList: emptyEditorTimeline(),
        },
      });
      return this.dto(row);
    });
  }

  async get(id: string) {
    return this.dto(await this.find(this.db, id));
  }

  private async dto(version: VideoVersion): Promise<VersionDto> {
    return {
      ...versionHeader(version),
      createdAt: version.createdAt.toISOString(),
      timeline: timelineSchema.parse(version.cutList),
      gradeDirty: version.gradeDirty,
      lockedAt: version.lockedAt?.toISOString() ?? null,
      lockedById: version.lockedById,
      approvedAt: version.approvedAt?.toISOString() ?? null,
      createdById: version.createdById,
      gradedPreviewUrl: version.gradedProxyKey
        ? await this.store.signRead(version.gradedProxyKey)
        : null,
    };
  }

  async timeline(id: string) {
    const version = await this.find(this.db, id);
    const active = await this.db.versionEditLock.findFirst({
      where: { versionId: id, heartbeatAt: { gt: new Date(Date.now() - twoMinutes) } },
    });
    return {
      timeline: timelineSchema.parse(version.cutList),
      updatedAt: version.updatedAt.toISOString(),
      lockedBy: active?.userId ?? null,
    };
  }

  async snapshots(id: string) {
    await this.find(this.db, id);
    const rows = await this.db.versionSnapshot.findMany({
      where: { versionId: id },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 100,
      select: { id: true, label: true, versionId: true, createdById: true, createdAt: true },
    });
    return rows.map(snapshotHeader);
  }

  async snapshot(id: string, sid: string) {
    await this.find(this.db, id);
    const row = await this.db.versionSnapshot.findFirst({ where: { id: sid, versionId: id } });
    if (!row) throw new AppError(404, ErrorCode.NOT_FOUND, '剪辑快照不存在');
    const { timeline, ...rest } = row;
    return { ...snapshotHeader(rest), timeline: timelineSchema.parse(timeline) };
  }

  save(id: string, input: SaveTimelineInput) {
    return this.edit(id, async (tx, version) => {
      if (version.updatedAt.valueOf() !== Date.parse(input.updatedAt)) throw versionConflict();
      await this.validate(tx, version.projectId, input.timeline);
      const old = clipIdentity(timelineSchema.parse(version.cutList));
      const next = clipIdentity(input.timeline);
      const added: string[] = [];
      for (const [ref, assetId] of next) {
        if (!old.has(ref)) added.push(ref);
        else if (old.get(ref) !== assetId)
          throw new AppError(400, ErrorCode.TIMELINE_INVALID, '已分配的片段标识不能指向不同素材');
      }
      if (added.length) {
        const previous = await tx.$queryRaw<{ ref: string; assetId: string | null }[]>`
          SELECT DISTINCT r.value ->> 'ref' AS "ref", r.value ->> 'assetId' AS "assetId"
          FROM "version_snapshots" AS s
          CROSS JOIN LATERAL jsonb_path_query(s."timeline", '$.tracks[*].clips[*]') AS r(value)
          WHERE s."version_id" = ${id}::uuid AND (r.value ->> 'ref') = ANY(${added}::text[])
        `;
        if (previous.some(({ ref, assetId }) => next.get(ref) !== assetId)) {
          throw new AppError(400, ErrorCode.TIMELINE_INVALID, '历史片段标识不能指向不同素材');
        }
      }
      return this.persist(tx, version, input.timeline);
    });
  }

  rollback(id: string, sid: string, updatedAt: string) {
    return this.edit(id, async (tx, version) => {
      if (version.updatedAt.valueOf() !== Date.parse(updatedAt)) throw versionConflict();
      const snapshot = await tx.versionSnapshot.findFirst({ where: { id: sid, versionId: id } });
      if (!snapshot) throw new AppError(404, ErrorCode.NOT_FOUND, '剪辑快照不存在');
      const timeline = timelineSchema.parse(snapshot.timeline);
      await this.validate(tx, version.projectId, timeline);
      return this.persist(tx, version, timeline, '回滚');
    });
  }

  private async persist(tx: Tx, version: VideoVersion, timeline: Timeline, label?: string) {
    const updatedAt = new Date(Math.max(Date.now(), version.updatedAt.valueOf() + 1));
    const before = timelineSchema.safeParse(version.cutList);
    if (!before.success || timelineHash(before.data) !== timelineHash(timeline))
      await supersedeVersionMasters(tx, version.id);
    await tx.videoVersion.update({
      where: { id: version.id },
      data: {
        cutList: timeline,
        updatedAt,
        gradeDirty: Boolean(version.gradedProxyKey) || version.gradeDirty,
      },
    });
    const snapshot = await tx.versionSnapshot.create({
      data: {
        versionId: version.id,
        timeline,
        createdById: this.actor.user.id,
        label,
      },
    });
    return { updatedAt: updatedAt.toISOString(), snapshotId: snapshot.id };
  }

  async validate(tx: Tx, projectId: string, timeline: Timeline) {
    validateEditorTimeline(timeline);
    await assertPickedTimelineAssets(tx, this.actor, projectId, timeline);
    const ids = [
      ...new Set([...clipIdentity(timeline).values()].filter((id): id is string => id !== null)),
    ];
    if (!ids.length) return;
    await tx.$queryRaw`SELECT "id" FROM "assets" WHERE "id" = ANY(${ids}::uuid[]) ORDER BY "id" FOR SHARE`;
    await assertPickedTimelineAssets(tx, this.actor, projectId, timeline);
    const assets = new Map(
      (
        await tx.asset.findMany({
          where: { id: { in: ids } },
          select: {
            id: true,
            type: true,
            durationMs: true,
            audioChannels: true,
            proxyKey: true,
            rightsType: true,
          },
        })
      ).map((asset) => [asset.id, asset]),
    );
    if ([...assets.values()].some(({ rightsType }) => rightsType === 'UNKNOWN')) {
      throw new AppError(409, ErrorCode.ASSET_RIGHTS_UNKNOWN, '素材版权状态未确认，不能进入粗剪');
    }
    for (const track of timeline.tracks) {
      if (track.type === 'subtitle') continue;
      for (const clip of track.clips) {
        const asset = assets.get(clip.assetId);
        if (
          !asset ||
          !asset.proxyKey ||
          (track.type === 'video' && asset.type !== 'VIDEO' && asset.type !== 'IMAGE') ||
          (track.type === 'audio' && (asset.audioChannels ?? 0) < 1) ||
          (asset.type !== 'IMAGE' && (!asset.durationMs || clip.sourceOutMs > asset.durationMs))
        ) {
          throw new AppError(
            400,
            ErrorCode.TIMELINE_INVALID,
            '素材与轨道类型不匹配、代理不可用或修剪超出素材时长',
          );
        }
      }
    }
  }

  async picked(id: string, query: EditorAssetsFilter) {
    const version = await this.find(this.db, id);
    const { tag, keyword, bin, page, pageSize, ids, type } = query;
    const scope: Prisma.ProjectAssetWhereInput = {
      projectId: version.projectId,
      project: visibleProjects(this.actor),
      selection: 'PICKED',
      bin,
      assetId: ids ? { in: ids } : undefined,
      asset: {
        AND: [
          visibleAssets(this.actor),
          {
            status: 'READY',
            rightsType: { not: 'UNKNOWN' },
            type: { in: ['VIDEO', 'AUDIO', 'IMAGE'], equals: type },
            proxyKey: { not: null },
            tags: tag ? { has: tag } : undefined,
            name: keyword ? { contains: keyword, mode: 'insensitive' } : undefined,
          },
        ],
      },
    };
    const [rows, total] = await this.db.$transaction(
      [
        this.db.projectAsset.findMany({
          where: scope,
          orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
          skip: (page - 1) * pageSize,
          take: pageSize,
          select: {
            bin: true,
            asset: {
              select: {
                id: true,
                name: true,
                type: true,
                tags: true,
                width: true,
                height: true,
                durationMs: true,
                proxyKey: true,
                thumbnailKey: true,
                waveformKey: true,
                audioChannels: true,
              },
            },
          },
        }),
        this.db.projectAsset.count({ where: scope }),
      ],
      { isolationLevel: 'RepeatableRead' },
    );
    const sign = (key: string | null) => (key ? this.store.signRead(key) : null);
    const items = await Promise.all(
      rows.map(async ({ bin: group, asset: { proxyKey, thumbnailKey, waveformKey, ...asset } }) => {
        const [proxyUrl, thumbnailUrl, waveformUrl] = await Promise.all([
          sign(proxyKey),
          sign(thumbnailKey),
          sign(waveformKey),
        ]);
        return { ...asset, bin: group, proxyUrl, thumbnailUrl, waveformUrl };
      }),
    );
    return { items, total };
  }

  lock(id: string) {
    return this.edit(id, async (tx) => {
      const now = new Date();
      const active = await tx.versionEditLock.findUnique({
        where: { versionId: id },
        include: { user: { select: { displayName: true } } },
      });
      if (
        active &&
        active.userId !== this.actor.user.id &&
        active.heartbeatAt.valueOf() > now.valueOf() - twoMinutes
      ) {
        return {
          versionId: id,
          userId: active.userId,
          acquiredAt: active.acquiredAt.toISOString(),
          heartbeatAt: active.heartbeatAt.toISOString(),
          displayName: active.user.displayName,
        };
      }
      const sameUser = active?.userId === this.actor.user.id;
      const entry = await tx.versionEditLock.upsert({
        where: { versionId: id },
        create: { versionId: id, userId: this.actor.user.id, heartbeatAt: now },
        update: {
          userId: this.actor.user.id,
          acquiredAt: sameUser ? active.acquiredAt : now,
          heartbeatAt: now,
        },
      });
      return {
        versionId: id,
        userId: entry.userId,
        acquiredAt: entry.acquiredAt.toISOString(),
        heartbeatAt: entry.heartbeatAt.toISOString(),
        displayName: this.actor.user.displayName,
      };
    });
  }

  async activeLock(id: string) {
    await this.find(this.db, id);
    const active = await this.db.versionEditLock.findFirst({
      where: { versionId: id, heartbeatAt: { gt: new Date(Date.now() - twoMinutes) } },
      include: { user: { select: { displayName: true } } },
    });
    return (
      active && {
        versionId: id,
        userId: active.userId,
        displayName: active.user.displayName,
        acquiredAt: active.acquiredAt.toISOString(),
        heartbeatAt: active.heartbeatAt.toISOString(),
      }
    );
  }

  async release(id: string) {
    await this.find(this.db, id);
    const { count } = await this.db.versionEditLock.deleteMany({
      where: { versionId: id, userId: this.actor.user.id },
    });
    return { affected: count };
  }
}
