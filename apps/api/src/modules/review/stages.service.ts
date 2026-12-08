import type { Prisma, PrismaClient, VideoVersion } from '@prisma/client';
import { ErrorCode, type Stage, timelineSchema } from '@video/contracts';

import type { AssetStorage } from '../../shared/asset-storage.js';
import { editorJobParams } from '../../shared/editor-render.js';
import { AppError, type requestAudit } from '../../shared/http.js';
import { visibleAssets } from '../../shared/visibility.js';
import type { Principal } from '../auth/identity.js';
import { VersionsService } from '../versions/versions.service.js';
import { approverNodes } from './approval-templates.js';
import { type ReviewSource, selectReviewSource, storedReviewSource } from './review-source.js';
import { manualNextStage } from './stage-rules.js';

export type Audit = ReturnType<typeof requestAudit>;
export const stageBlocked = (reason: string) =>
  new AppError(409, ErrorCode.STAGE_REQUIREMENTS_NOT_MET, reason);
export const nextRevision = (version: VideoVersion) =>
  new Date(Math.max(Date.now(), version.updatedAt.valueOf() + 1));

async function licenseBlocker(
  tx: Prisma.TransactionClient,
  actor: Principal,
  version: VideoVersion,
  allPicked: boolean,
  lock: boolean,
  source?: ReviewSource | null,
) {
  const timeline = timelineSchema.parse(version.cutList);
  const used = [
    ...new Set(
      timeline.tracks.flatMap((track) =>
        track.type === 'subtitle' ? [] : track.clips.map(({ assetId }) => assetId),
      ),
    ),
  ];
  const picked = await tx.projectAsset.findMany({
    where: {
      projectId: version.projectId,
      selection: 'PICKED',
      ...(allPicked ? {} : { assetId: { in: used } }),
    },
    select: { assetId: true },
  });
  if (!allPicked && picked.length !== used.length) return '时间线包含已移出精选池的素材';
  const ids = new Set(picked.map(({ assetId }) => assetId));
  if (source?.mode === 'graded') {
    const job = await tx.mediaJob.findUnique({
      where: { id: source.jobId },
      select: { params: true },
    });
    const params = editorJobParams.safeParse(job?.params).data;
    if (!params) return '无法核对本轮调色使用的素材';
    for (const lut of params.luts ?? []) ids.add(lut.id);
  }
  const orderedIds = [...ids].sort();
  if (!ids.size) return null;
  if (lock) {
    await tx.$queryRaw`SELECT "id" FROM "assets" WHERE "id" = ANY(${orderedIds}::uuid[]) ORDER BY "id" FOR SHARE`;
  }
  const rows = await tx.asset.findMany({
    where: { ...visibleAssets(actor), id: { in: orderedIds }, status: 'READY' },
    select: { rightsType: true },
  });
  if (rows.length !== ids.size) return '审片素材有不可用的条目';
  return rows.some(({ rightsType }) => rightsType === 'UNKNOWN') ? '素材版权状态未确认' : null;
}

export async function submissionBlockers(
  tx: Prisma.TransactionClient,
  actor: Principal,
  version: VideoVersion,
  lock = false,
) {
  const blockers: string[] = [];
  const source = await storedReviewSource(tx, version.id);
  if (!source) blockers.push('请先确认本轮审片用的预览');
  if (await tx.reviewComment.count({ where: { versionId: version.id, status: 'OPEN' } }))
    blockers.push('还有未处理的审片批注');
  const rights = await licenseBlocker(tx, actor, version, false, lock, source);
  if (rights) blockers.push(rights);
  return blockers;
}

export class StagesService {
  private readonly versions: VersionsService;

  constructor(
    private readonly db: PrismaClient,
    private readonly store: AssetStorage,
    private readonly actor: Principal,
  ) {
    this.versions = new VersionsService(db, store, actor);
  }

  private async validate(
    tx: Prisma.TransactionClient,
    version: VideoVersion,
    ungraded: boolean,
    lock: boolean,
  ) {
    const stage = version.productionStage;
    const nextStage = manualNextStage[stage];
    const blockers: string[] = [];
    let source = null;
    const project = await tx.project.findUniqueOrThrow({
      where: { id: version.projectId },
      select: { status: true, department: { select: { path: true } } },
    });
    if (
      !nextStage ||
      version.lockedAt ||
      version.status !== 'IN_PROGRESS' ||
      project.status === 'ARCHIVED'
    ) {
      return { nextStage: null, blockers: ['当前版本不能手动推进'], source };
    }
    if (stage === 'SORTING') {
      const rows = await tx.projectAsset.groupBy({
        by: ['selection'],
        where: { projectId: version.projectId },
        _count: true,
      });
      if (rows.some(({ selection }) => selection === 'UNMARKED'))
        blockers.push('还有未标记的项目素材');
      if (!rows.some(({ selection }) => selection === 'PICKED'))
        blockers.push('至少需要一项已精选素材');
      const rights = await licenseBlocker(tx, this.actor, version, true, lock);
      if (rights) blockers.push(rights);
    }
    if (stage === 'ROUGH_CUT' || stage === 'COLORING') {
      const timeline = timelineSchema.parse(version.cutList);
      if (!timeline.tracks.some((track) => track.type === 'video' && track.clips.length))
        blockers.push('视频轨至少需要一个片段');
      const rights = await licenseBlocker(tx, this.actor, version, false, lock);
      if (rights) blockers.push(rights);
    }
    if (stage === 'COLORING') {
      source = await selectReviewSource(tx, version, ungraded);
      if (!source)
        blockers.push(
          ungraded ? '请先生成完整的未调色预览' : '请生成当前带调色预览，或明确选择未调色预览',
        );
    }
    if (stage === 'INTERNAL_REVIEW') {
      blockers.push(...(await submissionBlockers(tx, this.actor, version)));
      if (!blockers.length) {
        const candidates = await tx.approvalTemplate.findMany({
          where: { active: true, deletedAt: null },
        });
        let usable = false;
        for (const template of candidates) {
          if (
            (await approverNodes(tx, template, project.department.path)).every(
              ({ assignees }) => assignees.length,
            )
          ) {
            usable = true;
            break;
          }
        }
        if (!usable) blockers.push('没有可用且各节点均有审批人的模板');
      }
    }
    return { nextStage, blockers, source };
  }

  checks(id: string, ungraded: boolean) {
    return this.db.$transaction(
      async (tx) => {
        const version = await this.versions.find(tx, id);
        const { nextStage, blockers } = await this.validate(tx, version, ungraded, false);
        return { canAdvance: !!nextStage && !blockers.length, nextStage, blockers };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  advance(id: string, toStage: Stage, ungraded: boolean, audit: Audit) {
    return this.versions.transact(id, async (tx, version) => {
      const { nextStage, blockers, source } = await this.validate(tx, version, ungraded, true);
      if (nextStage !== toStage || nextStage === 'APPROVING')
        throw new AppError(
          409,
          ErrorCode.VERSION_STAGE_INVALID,
          '无效的阶段推进，请按顺序推进并通过送审接口提交审批',
        );
      if (blockers.length) throw stageBlocked(blockers.join('；'));
      await tx.videoVersion.update({
        where: { id },
        data: { productionStage: nextStage, updatedAt: nextRevision(version) },
      });
      await tx.auditLog.create({
        data: {
          ...audit,
          actorId: this.actor.user.id,
          targetType: 'VideoVersion',
          targetId: id,
          action: source ? 'version.review.start' : 'version.stage.advance',
          before: { productionStage: version.productionStage },
          after: { productionStage: nextStage, source },
        },
      });
      return { productionStage: nextStage };
    });
  }
}
