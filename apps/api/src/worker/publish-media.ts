import { createWriteStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import type { MediaJob, Prisma, PrismaClient, PublishTask } from '@prisma/client';
import { ErrorCode } from '@video/contracts';
import type { z } from 'zod';

import { type PlatformRegistry } from '../modules/publish/platforms/registry.js';
import {
  PlatformError,
  PlatformSubmissionRejected,
  type PublishContext,
} from '../modules/publish/platforms/types.js';
import {
  publishInputSnapshot,
  publishJobKey,
  publishJobType,
  publishRetryLimit,
  publishWorkState,
} from '../modules/publish/publish-state.js';
import { assertPublishRights } from '../modules/publish/publish.service.js';
import type { AssetStorage } from '../shared/asset-storage.js';
import { type ToolConfig, execute, probe } from './media-tools.js';
import { lease, touch } from './queue.js';

type Snapshot = z.output<typeof publishInputSnapshot>;
type Upload = z.output<typeof publishWorkState>;
const oneSecond = 1000;
const clock = () => new Date();
const unconfirmedSubmission = () =>
  new PlatformError(
    ErrorCode.PLATFORM_SUBMISSION_UNCONFIRMED,
    '平台可能已接收发布请求，请先到平台核实发布结果',
  );

async function copy(store: AssetStorage, key: string, path: string) {
  const { body } = await store.download(key);
  if (!(body instanceof Readable))
    throw new PlatformError(ErrorCode.PLATFORM_TEMPORARY_ERROR, '对象存储未返回可读取文件', true);
  await pipeline(body, createWriteStream(path));
}

function ensureMaster(
  task: {
    masterRender: { status: string; deletedAt: Date | null; storageKey: string | null } | null;
  },
  key: string,
) {
  if (
    task.masterRender?.status !== 'READY' ||
    task.masterRender.deletedAt ||
    task.masterRender.storageKey !== key
  )
    throw new PlatformError(ErrorCode.MASTER_SUPERSEDED, '源母版已过期或移除');
}

/** FFmpeg crop and colorspace filter options, https://ffmpeg.org/ffmpeg-filters.html (2026-12-04). */
export function platformCrop(width: number, height: number, inputs: Snapshot) {
  const { width: targetW, height: targetH, timelineWidth, timelineHeight, crop } = inputs;
  const fittedScale = Math.min(width / timelineWidth, height / timelineHeight);
  const contentW = timelineWidth * fittedScale;
  const contentH = timelineHeight * fittedScale;
  const aspect = targetW / targetH;
  const even = (value: number) => Math.floor(value / 2) * 2;
  const cropW = Math.max(2, even(Math.min(contentW, contentH * aspect)));
  const cropH = Math.max(2, even(Math.min(contentH, contentW / aspect)));
  const x = crop ? crop.x + crop.w / 2 : 0.5;
  const y = crop ? crop.y + crop.h / 2 : 0.5;
  const offsetX = Math.max(
    (width - contentW) / 2,
    Math.min((width + contentW) / 2 - cropW, (width - contentW) / 2 + x * contentW - cropW / 2),
  );
  const offsetY = Math.max(
    (height - contentH) / 2,
    Math.min((height + contentH) / 2 - cropH, (height - contentH) / 2 + y * contentH - cropH / 2),
  );
  return { width: cropW, height: cropH, x: even(offsetX), y: even(offsetY) };
}

async function finishJob(tx: Prisma.TransactionClient, job: MediaJob) {
  return (
    (
      await tx.mediaJob.updateMany({
        where: lease(job),
        data: {
          status: 'SUCCEEDED',
          workerId: null,
          progress: 100,
          errorMessage: null,
          finishedAt: clock(),
        },
      })
    ).count === 1
  );
}

export async function exportPlatformMedia(
  db: PrismaClient,
  store: AssetStorage,
  tools: ToolConfig,
  job: MediaJob,
) {
  const params = publishInputSnapshot.parse(job.params);
  const task = await db.publishTask.findUniqueOrThrow({
    where: { id: job.targetId },
    include: { masterRender: true },
  });
  if (task.status === 'CANCELED') return;
  ensureMaster(task, params.masterKey);
  const inProgress = await db.publishTask.updateMany({
    where: { id: task.id, status: { in: ['PENDING_EXPORT', 'EXPORTING'] } },
    data: { status: 'EXPORTING' },
  });
  if (!inProgress.count) return;
  const folder = await mkdtemp(join(tmpdir(), 'videosystem-publish-'));
  const source = join(folder, 'source');
  const output = join(folder, 'variant.mp4');
  const key =
    'publish/' +
    task.id +
    '/' +
    job.id +
    '-' +
    job.startedAt?.valueOf() +
    '-' +
    job.attempt +
    '.mp4';
  let uploaded = false;
  let committed = false;
  const heartbeat = setInterval(() => void touch(db, job).catch(() => undefined), 15000);
  try {
    await copy(store, params.masterKey, source);
    const info = await probe(tools, source, 'VIDEO');
    if (!info.width || !info.height)
      throw new PlatformError(ErrorCode.PLATFORM_PARAM_INVALID, '无法读取母版画面尺寸');
    if (params.maxDurationMs && (info.durationMs ?? 0) > params.maxDurationMs)
      throw new PlatformError(ErrorCode.PLATFORM_PARAM_INVALID, '母版时长超过该平台的模拟限制');
    const crop = platformCrop(info.width, info.height, params);
    const inputColor = params.sourceColorSpace === 'bt2020' ? 'bt2020' : 'bt709';
    const transfer = params.sourceColorSpace === 'srgb' ? ':itrc=iec61966-2-1' : '';
    const video = [
      'crop=' + [crop.width, crop.height, crop.x, crop.y].join(':'),
      'scale=' + params.width + ':' + params.height,
      'colorspace=iall=' + inputColor + transfer + ':irange=tv:all=bt709:format=yuv420p:range=tv',
      'setsar=1',
    ].join(',');
    await execute(
      tools.FFMPEG_PATH,
      [
        '-hide_banner',
        '-nostdin',
        '-y',
        '-loglevel',
        'warning',
        '-filter_threads',
        '1',
        '-protocol_whitelist',
        'file,pipe',
        '-i',
        source,
        '-map',
        '0:v:0',
        '-map',
        '0:a:0?',
        '-vf',
        video,
        '-c:v',
        'libx264',
        '-threads',
        '2',
        '-preset',
        'veryfast',
        '-b:v',
        params.videoBitrate + 'k',
        '-c:a',
        'aac',
        '-b:a',
        params.audioBitrate + 'k',
        '-af',
        'loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000:out_chlayout=stereo',
        '-movflags',
        '+faststart',
        '-progress',
        'pipe:1',
        '-nostats',
        output,
      ],
      110 * 60000,
      (us) => {
        const progress = Math.min(94, Math.floor((us / (1000 * (info.durationMs ?? 1))) * 94));
        void touch(db, job, progress).catch(() => undefined);
      },
    );
    const infoOutput = await stat(output, { bigint: true });
    if (params.maxSizeBytes && infoOutput.size > BigInt(params.maxSizeBytes))
      throw new PlatformError(ErrorCode.PLATFORM_PARAM_INVALID, '平台变体超过文件大小限制');
    uploaded = true;
    await store.uploadFile(key, output, 'video/mp4');
    committed = await db.$transaction(async (tx) => {
      if (!(await finishJob(tx, job))) return false;
      await tx.publishTask.update({
        where: { id: task.id },
        data: { status: 'EXPORTED', exportKey: key },
      });
      const data = {
        targetId: task.id,
        targetType: 'PUBLISH_TASK',
        type: publishJobType.upload,
        idempotencyKey: publishJobKey(task.id, 'upload'),
        runAfter: task.scheduledAt ?? clock(),
        params,
      } as const;
      await tx.mediaJob.create({ data });
      return true;
    });
  } finally {
    clearInterval(heartbeat);
    if (uploaded && !committed) await store.remove(key).catch(() => undefined);
    await rm(folder, { recursive: true, force: true });
  }
}

function defer(
  tx: Prisma.TransactionClient,
  job: MediaJob,
  params: Upload,
  progress: number,
  delay: number,
  errorMessage?: string,
) {
  return tx.mediaJob.updateMany({
    where: lease(job),
    data: {
      status: 'QUEUED',
      attempt: 0,
      workerId: null,
      progress,
      runAfter: new Date(Date.now() + delay),
      params,
      errorMessage,
    },
  });
}

async function takePlatformSlot(
  db: PrismaClient,
  job: MediaJob,
  task: PublishTask,
  progress: Upload,
) {
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "platform_presets" WHERE "code" = ${task.platform}::"PlatformCode" FOR UPDATE`;
    // One call per platform per second (a token bucket of capacity one). The timestamp is durable.
    const [platform] = await tx.$queryRaw<{ active: boolean; last: Date | null }[]>`
      SELECT COALESCE(bool_or(
        j."status" = 'RUNNING' AND t."account_id" = ${task.accountId}::uuid AND
          (j."started_at", j."id") < (${job.startedAt}::timestamptz, ${job.id}::uuid)
      ), false) AS "active",
      MAX((j."params"->>'lastCallAt')::timestamptz) AS "last"
      FROM "publish_tasks" t JOIN "media_jobs" j ON j."target_id" = t."id"
      WHERE j."target_type" = 'PUBLISH_TASK' AND j."type" = 'PLATFORM_UPLOAD' AND j."id" <> ${job.id}::uuid
        AND t."platform" = ${task.platform}::"PlatformCode"
    `;
    const previous = Math.max(
      platform?.last?.valueOf() ?? 0,
      Date.parse(progress.lastCallAt ?? '') || 0,
    );
    if (platform?.active || Date.now() - previous < oneSecond) {
      await defer(tx, job, progress, Math.max(60, job.progress), oneSecond);
      return null;
    }
    const params = { ...progress, lastCallAt: clock().toISOString() };
    if (
      !(
        await tx.mediaJob.updateMany({
          where: lease(job),
          data: { params, progress: Math.max(60, job.progress) },
        })
      ).count
    )
      return null;
    const changed = await tx.publishTask.updateMany({
      where: { id: task.id, status: { in: ['EXPORTED', 'PUBLISHING'] } },
      data: { status: 'PUBLISHING' },
    });
    if (changed.count) return params;
    await finishJob(tx, job);
    return null;
  });
}

async function uploadError(
  db: PrismaClient,
  job: MediaJob,
  task: PublishTask,
  progress: Upload,
  failure: unknown,
  rejectedSubmission: boolean,
) {
  const error =
    failure instanceof PlatformError
      ? failure
      : new PlatformError(
          ErrorCode.PLATFORM_TEMPORARY_ERROR,
          '平台或存储暂不可用，请稍后重试',
          true,
        );
  const retry = error.retryable && task.retryCount < publishRetryLimit;
  await db.$transaction(async (tx) => {
    const params = { ...progress };
    if (rejectedSubmission) delete params.submittedAt;
    const changed = retry
      ? await defer(
          tx,
          job,
          params,
          Math.max(60, job.progress),
          2000 * 2 ** task.retryCount,
          error.message,
        )
      : await tx.mediaJob.updateMany({
          where: lease(job),
          data: {
            status: 'FAILED',
            params,
            workerId: null,
            finishedAt: clock(),
            errorMessage: error.message,
          },
        });
    if (!changed.count) return;
    await tx.publishTask.update({
      where: { id: task.id },
      data: {
        status: retry ? 'PUBLISHING' : 'FAILED',
        retryCount: retry ? { increment: 1 } : undefined,
        errorCode: error.code,
        errorMessage: error.message,
      },
    });
    if (error.code === ErrorCode.PLATFORM_TOKEN_EXPIRED)
      await tx.platformAccount.updateMany({
        where: { id: task.accountId, status: 'ACTIVE' },
        data: { status: 'INVALID' },
      });
  });
}

async function checkRights(db: PrismaClient, ids: string[]) {
  try {
    await assertPublishRights(db, ids, clock());
  } catch {
    throw new PlatformError(ErrorCode.ASSET_RIGHTS_UNKNOWN, '素材或封面的版权未确认或已过期');
  }
}

export async function uploadPlatformMedia(
  db: PrismaClient,
  store: AssetStorage,
  registry: PlatformRegistry,
  job: MediaJob,
) {
  const previous = publishWorkState.parse(job.params);
  const task = await db.publishTask.findUniqueOrThrow({
    where: { id: job.targetId },
    include: { account: true, masterRender: true },
  });
  const reserved = await takePlatformSlot(db, job, task, previous);
  if (!reserved) return;
  let progress: Upload = reserved;
  let canReplay = false;
  let submitting = false;
  try {
    const adapter = registry.get(task.platform);
    canReplay = adapter.supportsIdempotentPublish === true;
    if (progress.submittedAt && !task.platformTaskId && !canReplay) throw unconfirmedSubmission();
    const account = await adapter.ensureAuthorized(task.account);
    if (account.tokenExpiresAt?.valueOf() !== task.account.tokenExpiresAt?.valueOf()) {
      const refreshed = await db.platformAccount.updateMany({
        where: {
          id: account.id,
          status: 'ACTIVE',
          deletedAt: null,
          tokenExpiresAt: task.account.tokenExpiresAt,
        },
        data: {
          tokenExpiresAt: account.tokenExpiresAt,
          lastSyncAt: account.lastSyncAt,
          accessTokenEnc: account.accessTokenEnc,
          refreshTokenEnc: account.refreshTokenEnc,
        },
      });
      if (!refreshed.count)
        throw new PlatformError(
          ErrorCode.PLATFORM_TEMPORARY_ERROR,
          '账号授权状态已变化，稍后重试',
          true,
        );
    }
    const context: PublishContext = {
      account,
      filePath: '',
      title: task.title,
      description: task.description ?? '',
      tags: task.tags,
      topicIds: task.topicIds,
      publishAt: task.scheduledAt ?? undefined,
      taskId: task.id,
      idempotencyKey: task.idempotencyKey,
      requestedAt: new Date(progress.submittedAt ?? Date.now()),
      retryCount: task.retryCount,
    };
    if (task.platformTaskId) {
      const status = await adapter.queryPublishStatus(account, task.platformTaskId);
      if (status === 'failed')
        throw new PlatformError(ErrorCode.PLATFORM_PARAM_INVALID, '平台未通过处理');
      const current = progress;
      await db.$transaction(async (tx) => {
        if (status === 'processing') {
          await defer(tx, job, current, 90, 1600);
          return;
        }
        if (!(await finishJob(tx, job))) return;
        await tx.publishTask.update({
          where: { id: task.id },
          data: {
            status: 'PUBLISHED',
            publishedAt: clock(),
            publishUrl: current.platformUrl,
            errorCode: null,
            errorMessage: null,
          },
        });
      });
      return;
    }
    ensureMaster(task, progress.masterKey);
    await checkRights(db, progress.assetIds);
    const mediaId = progress.mediaId;
    if (!mediaId) {
      if (!task.exportKey)
        throw new PlatformError(ErrorCode.PLATFORM_EXPORT_FAILED, '发布变体尚不可用');
      const folder = await mkdtemp(join(tmpdir(), 'videosystem-platform-upload-'));
      try {
        context.filePath = join(folder, 'variant.mp4');
        await copy(store, task.exportKey, context.filePath);
        if (progress.coverKey) {
          context.coverPath = join(folder, 'cover');
          await copy(store, progress.coverKey, context.coverPath);
        }
        const { mediaId } = await adapter.uploadMedia(context);
        await db.$transaction(async (tx) =>
          defer(tx, job, { ...progress, mediaId }, 78, oneSecond),
        );
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
      return;
    }
    const submittedAt = progress.submittedAt ?? clock().toISOString();
    if (!progress.submittedAt) {
      progress = { ...progress, submittedAt };
      const saved = await db.mediaJob.updateMany({ where: lease(job), data: { params: progress } });
      if (!saved.count) return;
    }
    context.requestedAt = new Date(submittedAt);
    submitting = true;
    const result = await adapter.publish(context, mediaId);
    const next = { ...progress, platformUrl: result.publishUrl };
    await db.$transaction(async (tx) => {
      if (!(await defer(tx, job, next, 88, oneSecond)).count) return;
      await tx.publishTask.update({
        where: { id: task.id },
        data: {
          platformTaskId: result.platformTaskId,
          errorCode: null,
          errorMessage: null,
        },
      });
    });
  } catch (error) {
    const rejectedSubmission = submitting && error instanceof PlatformSubmissionRejected;
    const failure =
      submitting && !canReplay && !rejectedSubmission ? unconfirmedSubmission() : error;
    await uploadError(db, job, task, progress, failure, rejectedSubmission);
  }
}
