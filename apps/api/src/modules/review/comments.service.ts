import type {
  CommentStatus,
  Prisma,
  PrismaClient,
  ReviewComment,
  VideoVersion,
} from '@prisma/client';
import {
  type CreateReviewComment,
  ErrorCode,
  type ResolveReviewComment,
  clipEnd,
  timelineSchema,
} from '@video/contracts';

import type { AssetStorage } from '../../shared/asset-storage.js';
import { AppError, forbidden, notFound } from '../../shared/http.js';
import { visibleProjects } from '../../shared/visibility.js';
import type { Principal } from '../auth/identity.js';
import { VersionsService } from '../versions/versions.service.js';
import { storedReviewSource } from './review-source.js';
import { type Audit, stageBlocked } from './stages.service.js';

export class CommentsService {
  private readonly versions: VersionsService;

  constructor(
    private readonly db: PrismaClient,
    private readonly store: AssetStorage,
    private readonly actor: Principal,
  ) {
    this.versions = new VersionsService(db, store, actor);
  }

  async list(id: string, status?: CommentStatus) {
    const version = await this.versions.find(this.db, id);
    const rows = await this.db.reviewComment.findMany({
      where: { versionId: version.id, status },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const jobs = await this.db.mediaJob.findMany({
      where: {
        targetType: 'REVIEW_COMMENT',
        type: 'REVIEW_FRAME',
        targetId: { in: rows.map(({ id }) => id) },
      },
      select: { targetId: true, status: true },
    });
    const states = new Map(jobs.map(({ targetId, status: state }) => [targetId, state]));
    return Promise.all(rows.map((row) => this.dto(row, states.get(row.id) ?? null)));
  }

  create(versionId: string, input: CreateReviewComment, audit: Audit) {
    return this.versions.transact(versionId, async (tx, version) => {
      this.assertInReview(version);
      const source = await storedReviewSource(tx, versionId);
      if (!source) throw stageBlocked('当前版本没有可供审片的预览');
      const { durationMs, tracks } = timelineSchema.parse(version.cutList);
      const timecodeMs = input.timecodeMs ?? null;
      const clipRef = input.clipRef ?? null;
      if (timecodeMs !== null && timecodeMs >= durationMs)
        throw new AppError(400, ErrorCode.VALIDATION_FAILED, '批注时间码超出视频范围');
      if (
        clipRef &&
        !tracks.some(
          (track) =>
            track.type === 'video' &&
            track.clips.some(
              (clip) =>
                clip.ref === clipRef &&
                (timecodeMs === null ||
                  (clip.timelineStartMs <= timecodeMs && timecodeMs < clipEnd(clip))),
            ),
        )
      ) {
        throw new AppError(400, ErrorCode.VALIDATION_FAILED, '批注引用的片段与时间码不匹配');
      }
      const row = await tx.reviewComment.create({
        data: { versionId, timecodeMs, clipRef, body: input.body, createdById: this.actor.user.id },
      });
      const job =
        timecodeMs === null
          ? null
          : await tx.mediaJob.create({
              data: {
                targetType: 'REVIEW_COMMENT',
                type: 'REVIEW_FRAME',
                targetId: row.id,
                params: { sourceKey: source.key, timecodeMs },
              },
            });
      await this.log(tx, audit, 'review.comment.create', row, undefined, {
        timecodeMs,
        clipRef,
        body: input.body,
      });
      return this.dto(row, job?.status ?? null);
    });
  }

  async resolve(id: string, { action, reply }: ResolveReviewComment, audit: Audit) {
    const initial = await this.db.reviewComment.findFirst({
      where: { id, version: { deletedAt: null, project: visibleProjects(this.actor) } },
      select: { versionId: true },
    });
    if (!initial) throw notFound();
    return this.versions.transact(initial.versionId, async (tx, version) => {
      this.assertInReview(version);
      const permissions = this.actor.user.permissions;
      const canResolve = permissions.includes('comment:resolve');
      if (!canResolve && (action !== 'RESOLVED' || !permissions.includes('comment:reply')))
        throw forbidden();
      const before = await tx.reviewComment.findUniqueOrThrow({ where: { id } });
      if (before.status !== 'OPEN') throw new AppError(409, ErrorCode.CONFLICT, '此批注已处理');
      const row = await tx.reviewComment.update({
        where: { id },
        data: { status: action, reply, resolvedById: this.actor.user.id, resolvedAt: new Date() },
      });
      const job = await tx.mediaJob.findFirst({
        where: { targetType: 'REVIEW_COMMENT', type: 'REVIEW_FRAME', targetId: id },
        select: { status: true },
      });
      await this.log(
        tx,
        audit,
        'review.comment.resolve',
        row,
        { status: before.status },
        { status: action, reply },
      );
      return this.dto(row, job?.status ?? null);
    });
  }

  private assertInReview(version: VideoVersion) {
    if (
      version.productionStage !== 'INTERNAL_REVIEW' ||
      version.status !== 'IN_PROGRESS' ||
      version.lockedAt
    )
      throw new AppError(409, ErrorCode.VERSION_STAGE_INVALID, '只有内部审片阶段可以修改批注');
  }

  private async dto(
    row: ReviewComment,
    frameStatus: 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'CANCELED' | null,
  ) {
    const { id, versionId, timecodeMs, clipRef, body, status, reply, resolvedById, createdById } =
      row;
    return {
      id,
      versionId,
      timecodeMs,
      clipRef,
      body,
      status,
      reply,
      resolvedById,
      createdById,
      frameStatus,
      frameUrl: row.frameKey ? await this.store.signRead(row.frameKey) : null,
      resolvedAt: row.resolvedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private log(
    tx: Prisma.TransactionClient,
    audit: Audit,
    action: string,
    row: ReviewComment,
    before: Prisma.InputJsonObject | undefined,
    after: Prisma.InputJsonObject,
  ) {
    return tx.auditLog.create({
      data: {
        ...audit,
        actorId: this.actor.user.id,
        action,
        targetType: 'ReviewComment',
        targetId: row.id,
        before,
        after: { ...after, versionId: row.versionId },
      },
    });
  }
}
