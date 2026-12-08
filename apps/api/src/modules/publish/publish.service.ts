import type { MediaJob, Prisma, PrismaClient, VideoVersion } from '@prisma/client';
import {
  ErrorCode,
  publishPlanInputSchema,
  publishTaskDtoSchema,
  publishTaskListQuerySchema,
  timelineSchema,
} from '@video/contracts';
import type { z } from 'zod';

import type { AssetStorage } from '../../shared/asset-storage.js';
import { AppError, notFound } from '../../shared/http.js';
import { timelineHash } from '../../shared/master-state.js';
import { visibleAssets, visibleProjects } from '../../shared/visibility.js';
import type { Principal } from '../auth/identity.js';
import { ReviewPlayback } from '../review/review-playback.js';
import { VersionsService } from '../versions/versions.service.js';
import type { PlatformRegistry } from './platforms/registry.js';
import { platformAccountScope } from './platforms.service.js';
import {
  cancelablePublishStates,
  normalPublishErrors,
  publishInputSnapshot,
  publishJobKey,
  publishJobType,
  publishRetryLimit,
  publishWorkState,
} from './publish-state.js';

const relations = {
  account: { select: { displayName: true, status: true } },
  version: { select: { title: true } },
} satisfies Prisma.PublishTaskInclude;
type Task = Prisma.PublishTaskGetPayload<{ include: typeof relations }>;
const stamp = (value: Date | null) => value?.toISOString() ?? null;
const invalid = (message: string) =>
  new AppError(409, ErrorCode.PUBLISH_TASK_STATUS_INVALID, message);
const invalidParam = (message: string) =>
  new AppError(400, ErrorCode.PLATFORM_PARAM_INVALID, message);
const limitChars = (value: string) => Array.from(value).length;

function checkApproved(version: VideoVersion) {
  if (
    !version.lockedAt ||
    !version.approvedAt ||
    !['APPROVED', 'PUBLISHED'].includes(version.productionStage)
  )
    throw invalid('只有审批通过并锁定的版本可以发布');
}

function permitsRetry(row: Task) {
  return (
    row.status === 'FAILED' &&
    row.retryCount < publishRetryLimit &&
    (normalPublishErrors.has(row.errorCode ?? '') ||
      (row.errorCode === ErrorCode.PLATFORM_TOKEN_EXPIRED && row.account.status === 'ACTIVE'))
  );
}

function permitsCancel(row: Task, upload?: Pick<MediaJob, 'params'>) {
  return (
    cancelablePublishStates.some((state) => state === row.status) &&
    !row.platformTaskId &&
    !publishWorkState.safeParse(upload?.params).data?.submittedAt
  );
}

function dto(row: Task, jobs: readonly MediaJob[]) {
  const exported = jobs.find(({ type }) => type === publishJobType.export);
  const uploaded = jobs.find(({ type }) => type === publishJobType.upload);
  const progress =
    row.status === 'PUBLISHED'
      ? 100
      : row.status === 'PUBLISHING'
        ? (uploaded?.progress ?? 60)
        : row.status === 'EXPORTED'
          ? 60
          : Math.round((exported?.progress ?? 0) * 0.6);
  return publishTaskDtoSchema.parse({
    ...row,
    description: row.description ?? undefined,
    progress,
    mode: 'MOCK',
    versionTitle: row.version.title,
    accountName: row.account.displayName,
    canRetry: permitsRetry(row),
    canCancel: permitsCancel(row, uploaded),
    createdAt: stamp(row.createdAt),
    updatedAt: stamp(row.updatedAt),
    scheduledAt: stamp(row.scheduledAt),
    publishedAt: stamp(row.publishedAt),
  });
}

export async function assertPublishRights(tx: Prisma.TransactionClient, ids: string[], date: Date) {
  if (!ids.length) return;
  const count = await tx.asset.count({
    where: {
      id: { in: ids },
      deletedAt: null,
      status: 'READY',
      rightsType: { not: 'UNKNOWN' },
      OR: [{ rightsExpiresAt: null }, { rightsExpiresAt: { gt: date } }],
    },
  });
  if (count !== ids.length)
    throw new AppError(409, ErrorCode.ASSET_RIGHTS_UNKNOWN, '素材或封面的版权未确认或已过期');
}

function outputSize(width: number, height: number, aspect: '9:16' | '1:1' | '16:9') {
  const short = Math.min(width, height);
  const long = Math.max(width, height);
  if (aspect === '1:1') return { width: short, height: short };
  return aspect === '9:16' ? { width: short, height: long } : { width: long, height: short };
}

export class PublishService {
  private readonly versions: VersionsService;

  constructor(
    private readonly db: PrismaClient,
    private readonly store: AssetStorage,
    private readonly actor: Principal,
    private readonly registry: PlatformRegistry,
  ) {
    this.versions = new VersionsService(db, store, actor);
  }

  private scope() {
    return {
      project: visibleProjects(this.actor),
      version: { deletedAt: null },
    } satisfies Prisma.PublishTaskWhereInput;
  }

  private async find(tx: Prisma.TransactionClient, id: string) {
    const row = await tx.publishTask.findFirst({
      where: { ...this.scope(), id },
      include: relations,
    });
    if (!row) throw notFound();
    return row;
  }

  private jobs(tx: Prisma.TransactionClient, ids: string[]) {
    return tx.mediaJob.findMany({
      where: {
        targetType: 'PUBLISH_TASK',
        type: { in: Object.values(publishJobType) },
        targetId: { in: ids },
      },
    });
  }

  async list(query: z.output<typeof publishTaskListQuerySchema>) {
    const where = {
      ...this.scope(),
      status: query.status,
      platform: query.platform,
      projectId: query.projectId,
    };
    const [rows, total] = await this.db.$transaction(
      [
        this.db.publishTask.findMany({
          where,
          include: relations,
          orderBy: [{ [query.sortBy]: query.sortOrder }, { id: 'asc' }],
          skip: (query.page - 1) * query.pageSize,
          take: query.pageSize,
        }),
        this.db.publishTask.count({ where }),
      ],
      { isolationLevel: 'RepeatableRead' },
    );
    const jobs = await this.jobs(
      this.db,
      rows.map(({ id }) => id),
    );
    return {
      items: rows.map((row) =>
        dto(
          row,
          jobs.filter(({ targetId }) => targetId === row.id),
        ),
      ),
      total,
    };
  }

  async get(id: string) {
    return dto(await this.find(this.db, id), await this.jobs(this.db, [id]));
  }

  async sources(id: string) {
    const version = await this.versions.find(this.db, id);
    checkApproved(version);
    const timeline = timelineSchema.parse(version.cutList);
    const [masters, review] = await Promise.all([
      this.db.masterRender.findMany({
        where: {
          versionId: id,
          status: 'READY',
          deletedAt: null,
          sourceTimelineHash: timelineHash(timeline),
          storageKey: { not: null },
        },
        include: { spec: { select: { displayName: true } } },
        orderBy: { renderedAt: 'desc' },
      }),
      new ReviewPlayback(this.db, this.store, this.actor).playback(id),
    ]);
    return {
      width: timeline.width,
      height: timeline.height,
      overrides: timeline.platformOverrides,
      previewUrl: review.mp4Url,
      masters: masters.map(({ id, spec, renderedAt }) => ({
        id,
        name: spec.displayName,
        renderedAt: stamp(renderedAt),
      })),
    };
  }

  async submit(id: string, input: z.output<typeof publishPlanInputSchema>) {
    if (!this.registry.enabled)
      throw new AppError(
        501,
        ErrorCode.PLATFORM_NOT_IMPLEMENTED,
        '真实平台接入即将支持，模拟发布需启用',
      );
    return this.versions.transact(id, async (tx, version) => {
      checkApproved(version);
      const keys = input.items.map(
        ({ platform, accountId }) => id + ':' + platform + ':' + accountId,
      );
      const current = await tx.publishTask.findMany({
        where: { idempotencyKey: { in: keys } },
        include: relations,
      });
      const existing = new Map(current.map((row) => [row.idempotencyKey, row]));
      const pending = input.items.flatMap((item, index) => {
        const key = keys[index];
        return key && !existing.has(key) ? [{ item, key }] : [];
      });
      if (pending.length) {
        const timeline = timelineSchema.parse(version.cutList);
        await this.versions.validate(tx, version.projectId, timeline);
        const master = await tx.masterRender.findFirst({
          where: {
            id: input.masterRenderId,
            versionId: id,
            status: 'READY',
            deletedAt: null,
            sourceTimelineHash: timelineHash(timeline),
            storageKey: { not: null },
          },
          include: { spec: { select: { colorSpace: true } } },
          orderBy: { renderedAt: 'desc' },
        });
        if (!master?.storageKey)
          throw new AppError(409, ErrorCode.MASTER_SUPERSEDED, '请先为审批版本生成当前母版');
        await tx.$queryRaw`SELECT "id" FROM "master_renders" WHERE "id" = ${master.id}::uuid FOR SHARE`;
        const latest = await tx.masterRender.findUniqueOrThrow({ where: { id: master.id } });
        if (latest.deletedAt || latest.status !== 'READY') throw invalid('所选母版已过期或移除');
        const inputs = timeline.tracks.flatMap((track) =>
          track.type === 'subtitle' ? [] : track.clips.map(({ assetId }) => assetId),
        );
        for (const { item, key } of pending) {
          const {
            platform,
            accountId,
            publishAt,
            crop,
            title,
            description,
            tags,
            topicIds,
            aspectRatio,
            coverAssetId,
          } = item;
          const account = await tx.platformAccount.findFirst({
            where: { ...platformAccountScope(this.actor), id: accountId, platform },
          });
          if (!account) throw notFound();
          if (
            account.status !== 'ACTIVE' ||
            (account.tokenExpiresAt && account.tokenExpiresAt.valueOf() <= Date.now())
          )
            throw new AppError(409, ErrorCode.PLATFORM_TOKEN_EXPIRED, '请先模拟授权该账号');
          const preset = await tx.platformPreset.findUniqueOrThrow({ where: { code: platform } });
          if (!preset.aspectRatios.includes(aspectRatio))
            throw invalidParam('该平台规格不支持所选画幅');
          if (
            preset.videoCodec !== 'h264' ||
            preset.audioCodec !== 'aac' ||
            preset.container !== 'mp4'
          )
            throw new AppError(501, ErrorCode.PLATFORM_NOT_IMPLEMENTED, '该编码组合即将支持');
          if (
            limitChars(title) > preset.titleMaxLen ||
            limitChars(description ?? '') > preset.descMaxLen ||
            tags.length + topicIds.length > preset.tagMaxCount
          )
            throw invalidParam('标题、描述或话题数量超出 ' + preset.displayName + ' 的模拟规格');
          if (preset.maxDurationMs && timeline.durationMs > preset.maxDurationMs)
            throw invalidParam('版本时长超出平台规格');
          const cover = coverAssetId
            ? await tx.asset.findFirst({
                where: {
                  ...visibleAssets(this.actor),
                  id: coverAssetId,
                  type: 'IMAGE',
                  status: 'READY',
                },
                select: { storageKey: true },
              })
            : null;
          if (coverAssetId && !cover) throw notFound();
          const assetIds = [...new Set([...inputs, ...(coverAssetId ? [coverAssetId] : [])])];
          const scheduledAt = publishAt ? new Date(publishAt) : null;
          await assertPublishRights(
            tx,
            assetIds,
            new Date(Math.max(Date.now(), scheduledAt?.valueOf() ?? 0)),
          );
          const row = await tx.publishTask.create({
            data: {
              versionId: id,
              projectId: version.projectId,
              masterRenderId: master.id,
              createdById: this.actor.user.id,
              platform,
              accountId,
              title,
              description,
              tags,
              topicIds,
              coverAssetId,
              aspectRatio,
              scheduledAt,
              idempotencyKey: key,
            },
            include: relations,
          });
          const dimensions = outputSize(preset.width, preset.height, aspectRatio);
          const subject = crop ?? timeline.platformOverrides[platform]?.crop;
          const ratio = dimensions.width / dimensions.height;
          if (
            subject &&
            (subject.w * timeline.width > Math.min(timeline.width, timeline.height * ratio) + 1 ||
              subject.h * timeline.height > Math.min(timeline.height, timeline.width / ratio) + 1)
          )
            throw invalidParam('主体框大于目标画幅能保留的范围，请缩小裁切框');
          const params = publishInputSnapshot.parse({
            assetIds,
            masterKey: master.storageKey,
            coverKey: cover?.storageKey ?? null,
            timelineWidth: timeline.width,
            timelineHeight: timeline.height,
            sourceColorSpace: master.spec.colorSpace,
            ...dimensions,
            videoBitrate: preset.videoBitrate,
            audioBitrate: preset.audioBitrate,
            maxDurationMs: preset.maxDurationMs,
            maxSizeBytes: preset.maxSizeBytes?.toString() ?? null,
            crop: subject,
          });
          await tx.mediaJob.create({
            data: {
              targetType: 'PUBLISH_TASK',
              targetId: row.id,
              type: publishJobType.export,
              idempotencyKey: publishJobKey(row.id, 'export'),
              params,
            },
          });
          existing.set(key, row);
        }
      }
      const rows = keys.flatMap((key) => {
        const row = existing.get(key);
        return row ? [row] : [];
      });
      const jobs = await this.jobs(
        tx,
        rows.map(({ id }) => id),
      );
      return rows.map((row) =>
        dto(
          row,
          jobs.filter(({ targetId }) => targetId === row.id),
        ),
      );
    });
  }

  private async mutate(
    id: string,
    apply: (tx: Prisma.TransactionClient, row: Task, jobs: readonly MediaJob[]) => Promise<void>,
  ) {
    const initial = await this.find(this.db, id);
    await this.versions.transact(initial.versionId, async (tx) => {
      const jobs = await this.jobs(tx, [id]);
      for (const job of jobs.sort((a, b) => a.id.localeCompare(b.id)))
        await tx.$queryRaw`SELECT "id" FROM "media_jobs" WHERE "id" = ${job.id}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT "id" FROM "publish_tasks" WHERE "id" = ${id}::uuid FOR UPDATE`;
      return apply(tx, await this.find(tx, id), await this.jobs(tx, [id]));
    });
    return this.get(id);
  }

  cancel(id: string) {
    return this.mutate(id, async (tx, row, jobs) => {
      if (row.status === 'CANCELED') return;
      if (
        !permitsCancel(
          row,
          jobs.find(({ type }) => type === publishJobType.upload),
        )
      )
        throw invalid('已提交平台或已结束的任务不能取消');
      await tx.publishTask.update({ where: { id }, data: { status: 'CANCELED' } });
      await tx.mediaJob.updateMany({
        where: {
          targetType: 'PUBLISH_TASK',
          targetId: id,
          status: { in: ['QUEUED', 'RUNNING'] },
        },
        data: {
          status: 'FAILED',
          workerId: null,
          finishedAt: new Date(),
          errorMessage: '发布任务已取消',
        },
      });
    });
  }

  retry(id: string) {
    return this.mutate(id, async (tx, row, jobs) => {
      if (!permitsRetry(row)) throw invalid('此任务不可重试或已达到三次重试上限');
      const upload = jobs.find(({ type }) => type === publishJobType.upload);
      const job = upload ?? jobs.find(({ type }) => type === publishJobType.export);
      if (!job) throw invalid('找不到可重试的队列任务');
      await tx.publishTask.update({
        where: { id },
        data: {
          status: row.platformTaskId ? 'PUBLISHING' : upload ? 'EXPORTED' : 'PENDING_EXPORT',
          retryCount: { increment: 1 },
          errorCode: null,
          errorMessage: null,
        },
      });
      await tx.mediaJob.update({
        where: { id: job.id },
        data: {
          status: 'QUEUED',
          attempt: 0,
          workerId: null,
          runAfter: new Date(),
          errorMessage: null,
          finishedAt: null,
        },
      });
    });
  }

  async mockVideo(id: string) {
    const row = await this.find(this.db, id);
    if (row.status !== 'PUBLISHED' || !row.exportKey) throw notFound();
    return {
      title: row.title,
      platform: row.platform,
      videoUrl: await this.store.signRead(row.exportKey),
    };
  }
}
