import type { MediaJob, Prisma, PrismaClient } from '@prisma/client';
import { masterEncodingSchema, timelineSchema } from '@video/contracts';
import type { z } from 'zod';

import { gradeRows, loadGrades } from '../modules/grading/grading.service.js';
import { type editorJobParams, isEditorJob } from '../shared/editor-render.js';
import { timelineHash } from '../shared/master-state.js';
import { publishJobType, publishRetryLimit } from '../modules/publish/publish-state.js';
import { PlatformError } from '../modules/publish/platforms/types.js';

const maxAttempts = 3;
const staleAfterMs = 2 * 60 * 60 * 1000;
export const lease = (job: MediaJob) => ({
  id: job.id,
  workerId: job.workerId,
  attempt: job.attempt,
  startedAt: job.startedAt,
  status: 'RUNNING' as const,
});
export const isReviewFrame = (job: MediaJob) =>
  job.type === 'REVIEW_FRAME' && job.targetType === 'REVIEW_COMMENT';
export const isPublishJob = (job: MediaJob) =>
  job.targetType === 'PUBLISH_TASK' &&
  (job.type === publishJobType.export || job.type === publishJobType.upload);

export class InvalidAsset extends Error {}
export class MediaToolError extends Error {
  constructor(
    message: string,
    readonly exitCode?: number,
  ) {
    super(message);
  }
}

export async function claim(db: PrismaClient, workerId: string, now = new Date()) {
  return db.$transaction(async (tx) => {
    const [row] = await tx.$queryRaw<{ id: string; type: MediaJob['type'] }[]>`
      SELECT "id", "type" FROM "media_jobs"
      WHERE "status" = 'QUEUED' AND "run_after" <= ${now} AND "attempt" < ${maxAttempts}
      ORDER BY "run_after", "created_at", "id" LIMIT 1 FOR UPDATE SKIP LOCKED
    `;
    if (!row) return null;
    const job = await tx.mediaJob.update({
      where: { id: row.id },
      data: {
        status: 'RUNNING',
        workerId,
        attempt: { increment: 1 },
        startedAt: now,
        finishedAt: null,
        progress: row.type === publishJobType.upload ? undefined : 0,
      },
    });
    if (job.type === 'MASTER_EXPORT') await updateMasterStatus(tx, job.id, 'RENDERING');
    return job;
  });
}

export async function recoverStale(db: PrismaClient, now = new Date()) {
  const cutoff = new Date(now.getTime() - staleAfterMs);
  return db.$transaction(async (tx) => {
    const stale = await tx.mediaJob.findMany({
      where: { status: 'RUNNING', updatedAt: { lt: cutoff } },
    });
    let changed = 0;
    for (const job of stale) {
      const exhausted = job.attempt >= maxAttempts;
      const result = await tx.mediaJob.updateMany({
        where: { ...lease(job), updatedAt: { lt: cutoff } },
        data: {
          status: exhausted ? 'FAILED' : 'QUEUED',
          workerId: null,
          runAfter: now,
          finishedAt: exhausted ? now : null,
          errorMessage: '处理进程超过时限',
        },
      });
      changed += result.count;
      if (result.count) {
        if (exhausted) await markFailure(tx, job, 'FAILED');
        else if (job.type === 'MASTER_EXPORT') await updateMasterStatus(tx, job.id, 'PENDING');
      }
    }
    return changed;
  });
}

function updateMasterStatus(
  tx: Prisma.TransactionClient,
  jobId: string,
  status: 'PENDING' | 'RENDERING' | 'FAILED',
) {
  return tx.masterRender.updateMany({ where: { jobId, deletedAt: null }, data: { status } });
}

async function markFailure(
  tx: Prisma.TransactionClient,
  job: MediaJob,
  status: 'QUARANTINED' | 'FAILED',
) {
  if (job.targetType === 'ASSET') {
    await tx.asset.updateMany({ where: { id: job.targetId, deletedAt: null }, data: { status } });
  }
  if (job.type === 'MASTER_EXPORT') await updateMasterStatus(tx, job.id, 'FAILED');
  if (isPublishJob(job)) {
    const current = await tx.mediaJob.findUnique({
      where: { id: job.id },
      select: { errorMessage: true },
    });
    await tx.publishTask.updateMany({
      where: {
        id: job.targetId,
        status: { in: ['PENDING_EXPORT', 'EXPORTING', 'EXPORTED', 'PUBLISHING'] },
      },
      data: {
        status: 'FAILED',
        errorCode:
          job.type === publishJobType.export
            ? 'PLATFORM_EXPORT_FAILED'
            : 'PLATFORM_TEMPORARY_ERROR',
        errorMessage: current?.errorMessage,
      },
    });
  }
}

function description(error: unknown) {
  if (
    error instanceof InvalidAsset ||
    error instanceof MediaToolError ||
    error instanceof PlatformError
  )
    return error.message.slice(-2000);
  const name =
    error instanceof Error && /^[a-zA-Z0-9_]{1,80}$/.test(error.name) ? error.name : 'Unknown';
  return '素材处理暂不可用（' + name + '）';
}

export async function fail(db: PrismaClient, job: MediaJob, error: unknown, now = new Date()) {
  const quarantined = error instanceof InvalidAsset;
  const supportsAsset = job.type === 'PROXY_TRANSCODE' && job.targetType === 'ASSET';
  const unsupported =
    !supportsAsset && !isEditorJob(job) && !isReviewFrame(job) && !isPublishJob(job);
  const canRetry =
    !unsupported &&
    !quarantined &&
    !(error instanceof PlatformError && !error.retryable) &&
    job.attempt < maxAttempts;
  const errorMessage = unsupported
    ? 'MEDIA_JOB_NOT_IMPLEMENTED: ' + job.type + ' 即将支持'
    : description(error);
  await db.$transaction(async (tx) => {
    const publish = isPublishJob(job)
      ? await tx.publishTask.findUnique({
          where: { id: job.targetId },
          select: { retryCount: true },
        })
      : null;
    const retry = canRetry && (!publish || publish.retryCount < publishRetryLimit);
    const result = await tx.mediaJob.updateMany({
      where: lease(job),
      data: {
        status: retry ? 'QUEUED' : 'FAILED',
        workerId: null,
        errorMessage,
        runAfter: retry ? new Date(now.getTime() + 2000 * 2 ** (job.attempt - 1)) : now,
        finishedAt: retry ? null : now,
      },
    });
    if (result.count) {
      if (!retry) {
        await markFailure(tx, job, quarantined ? 'QUARANTINED' : 'FAILED');
        if (isPublishJob(job) && error instanceof PlatformError)
          await tx.publishTask.updateMany({
            where: { id: job.targetId, status: 'FAILED' },
            data: { errorCode: error.code },
          });
      } else if (job.type === 'MASTER_EXPORT') await updateMasterStatus(tx, job.id, 'PENDING');
      else if (isPublishJob(job) && job.type === publishJobType.export)
        await tx.publishTask.updateMany({
          where: { id: job.targetId, status: { in: ['PENDING_EXPORT', 'EXPORTING'] } },
          data: {
            status: 'PENDING_EXPORT',
            errorCode: 'PLATFORM_EXPORT_FAILED',
            errorMessage,
            retryCount: { increment: 1 },
          },
        });
    }
  });
}

export async function touch(db: PrismaClient, job: MediaJob, progress?: number) {
  await db.mediaJob.updateMany({
    where: { ...lease(job), progress: progress === undefined ? undefined : { lt: progress } },
    data: { progress, updatedAt: new Date() },
  });
}

export async function succeedEditorRender(
  db: PrismaClient,
  job: MediaJob,
  key: string,
  revision?: string,
  master?: {
    params: z.infer<typeof editorJobParams>;
    sizeBytes: bigint;
    checksum: string;
    durationMs: number | null;
  },
) {
  return db.$transaction(async (tx) => {
    if (master)
      await tx.$queryRaw`SELECT "id" FROM "video_versions" WHERE "id" = ${job.targetId}::uuid FOR UPDATE`;
    const result = await tx.mediaJob.updateMany({
      where: lease(job),
      data: {
        status: 'SUCCEEDED',
        workerId: null,
        progress: 100,
        errorMessage: null,
        finishedAt: new Date(),
      },
    });
    if (result.count === 1 && master) {
      const ref = master.params.master;
      if (!ref) throw new Error('MASTER_JOB_PARAMS_INVALID');
      const row = await tx.masterRender.findUniqueOrThrow({ where: { id: ref.id } });
      await tx.$queryRaw`SELECT "id" FROM "master_specs" WHERE "id" = ${row.specId}::uuid FOR SHARE`;
      const spec = await tx.masterSpec.findUniqueOrThrow({ where: { id: row.specId } });
      const version = await tx.videoVersion.findUniqueOrThrow({ where: { id: job.targetId } });
      const timeline = timelineSchema.parse(version.cutList);
      const grades = await loadGrades(tx, gradeRows(timeline, version.id));
      const current =
        !version.deletedAt &&
        !spec.deletedAt &&
        row.sourceTimelineHash === timelineHash(timeline) &&
        JSON.stringify(grades) === JSON.stringify(master.params.grades ?? []) &&
        JSON.stringify(masterEncodingSchema.parse(spec)) === JSON.stringify(ref.encoding);
      await tx.masterRender.update({
        where: { id: row.id },
        data: {
          status: current ? 'READY' : 'SUPERSEDED',
          storageKey: key,
          renderedAt: new Date(),
          sizeBytes: master.sizeBytes,
          durationMs: master.durationMs,
          checksum: master.checksum,
        },
      });
    }
    if (result.count === 1 && job.type === 'GRADED_PROXY' && revision) {
      const updatedAt = new Date(revision);
      await tx.videoVersion.updateMany({
        where: { id: job.targetId, deletedAt: null, updatedAt },
        data: { gradedProxyKey: key, gradeDirty: false, updatedAt },
      });
    }
    return result.count === 1;
  });
}

export async function succeedReviewFrame(db: PrismaClient, job: MediaJob, frameKey: string) {
  return db.$transaction(async (tx) => {
    const result = await tx.mediaJob.updateMany({
      where: lease(job),
      data: {
        status: 'SUCCEEDED',
        workerId: null,
        progress: 100,
        errorMessage: null,
        finishedAt: new Date(),
      },
    });
    if (!result.count) return false;
    await tx.reviewComment.update({ where: { id: job.targetId }, data: { frameKey } });
    return true;
  });
}

export async function assetStage(
  db: PrismaClient,
  job: MediaJob,
  status: 'UPLOADED' | 'SCANNING' | 'PROCESSING',
  progress: number,
) {
  await db.$transaction(async (tx) => {
    const current = await tx.mediaJob.updateMany({ where: lease(job), data: { progress } });
    if (current.count !== 1) throw new Error('MEDIA_JOB_LEASE_LOST');
    await tx.asset.update({ where: { id: job.targetId, deletedAt: null }, data: { status } });
  });
}

export async function succeed(db: PrismaClient, job: MediaJob, result: Prisma.AssetUpdateInput) {
  return db.$transaction(async (tx) => {
    const current = await tx.mediaJob.updateMany({
      where: lease(job),
      data: {
        status: 'SUCCEEDED',
        workerId: null,
        progress: 100,
        errorMessage: null,
        finishedAt: new Date(),
      },
    });
    if (current.count !== 1) return false;
    await tx.asset.update({
      where: { id: job.targetId, deletedAt: null },
      data: { ...result, status: 'READY' },
    });
    return true;
  });
}
