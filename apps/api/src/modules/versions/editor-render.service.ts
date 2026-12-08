import { createHash } from 'node:crypto';

import type { MediaJob, Prisma, PrismaClient } from '@prisma/client';
import {
  ErrorCode,
  type RenderPreviewInput,
  type Timeline,
  timelineSchema,
} from '@video/contracts';

import type { AssetStorage } from '../../shared/asset-storage.js';
import { editorJobParams, editorRenderKey, hlsMinDurationMs } from '../../shared/editor-render.js';
import { AppError } from '../../shared/http.js';
import type { Principal } from '../auth/identity.js';
import { gradeRows, loadGrades } from '../grading/grading.service.js';
import { resolveLuts } from '../grading/luts.js';
import { assertPickedTimelineAssets } from '../projects/picked-assets.js';
import { VersionsService } from './versions.service.js';

const renderMissing = () => new AppError(404, ErrorCode.NOT_FOUND, '渲染任务不存在');

export async function renderInputs(
  tx: Prisma.TransactionClient,
  actor: Principal,
  versionId: string,
  timeline: Timeline,
  original: boolean,
  includeGrades: boolean,
) {
  const ids = [
    ...new Set(
      timeline.tracks.flatMap((track) =>
        track.type === 'subtitle' ? [] : track.clips.map((clip) => clip.assetId),
      ),
    ),
  ];
  const assets = await tx.asset.findMany({
    where: { id: { in: ids } },
    select: { id: true, type: true, storageKey: true, proxyKey: true, audioChannels: true },
    orderBy: { id: 'asc' },
  });
  const grades = includeGrades ? await loadGrades(tx, gradeRows(timeline, versionId)) : [];
  const luts = await resolveLuts(
    tx,
    actor,
    grades.filter((grade) => grade.lutIntensity > 0),
    true,
  );
  return {
    grades,
    luts,
    sources: assets.map((asset) => ({
      id: asset.id,
      type: asset.type,
      key: original ? asset.storageKey : asset.proxyKey,
      audio: (asset.audioChannels ?? 0) > 0,
    })),
  };
}

export class EditorRenderService {
  private readonly versions: VersionsService;

  constructor(
    private readonly db: PrismaClient,
    private readonly store: AssetStorage,
    private readonly actor: Principal,
  ) {
    this.versions = new VersionsService(db, store, actor);
  }

  async submit(
    id: string,
    kind: 'preview' | 'reference' | 'graded' | 'export',
    options: RenderPreviewInput = {},
  ) {
    const type =
      kind === 'graded' ? 'GRADED_PROXY' : kind === 'export' ? 'MASTER_EXPORT' : 'ROUGH_PREVIEW';
    const job = await this.db.$transaction(
      async (tx) => {
        const initial = await this.versions.find(tx, id);
        await tx.$queryRaw`SELECT "id" FROM "projects" WHERE "id" = ${initial.projectId}::uuid FOR SHARE`;
        const version = await this.versions.find(tx, id);
        if (kind === 'export' && (version.lockedAt || version.status !== 'IN_PROGRESS')) {
          throw new AppError(
            409,
            ErrorCode.VERSION_LOCKED,
            '当前版本已锁定，不能从剪辑工作台重新导出',
          );
        }
        const timeline = timelineSchema.parse(version.cutList);
        if (!timeline.durationMs)
          throw new AppError(400, ErrorCode.TIMELINE_INVALID, '添加素材后才能渲染');
        await this.versions.validate(tx, version.projectId, timeline);
        const startMs = options.timecodeMs ?? options.startMs ?? 0;
        const requested =
          options.timecodeMs === undefined
            ? (options.durationMs ?? 10000)
            : Math.ceil(1000 / timeline.fps);
        const durationMs =
          kind === 'preview'
            ? Math.min(30000, requested, timeline.durationMs - startMs)
            : timeline.durationMs;
        if (durationMs <= 0)
          throw new AppError(400, ErrorCode.TIMELINE_INVALID, '预览区间超出时间线');
        const scale =
          kind === 'export' ? 1 : Math.min(1, 720 / timeline.height, 1280 / timeline.width);
        const dimension = (length: number) => {
          const scaled = length * scale;
          const rounded =
            kind === 'graded' || kind === 'reference'
              ? Math.round(scaled / 2) * 2
              : Math.round(scaled);
          return Math.max(2, rounded);
        };
        const inputs = await renderInputs(
          tx,
          this.actor,
          id,
          timeline,
          kind === 'export',
          kind === 'graded' || kind === 'export',
        );
        const params = editorJobParams.parse({
          timeline,
          startMs,
          durationMs,
          width: dimension(timeline.width),
          height: dimension(timeline.height),
          sources: inputs.sources,
          ...(inputs.grades.length ? { grades: inputs.grades } : {}),
          ...(inputs.luts.length ? { luts: inputs.luts } : {}),
          ...(kind === 'graded' ? { gradeRevision: version.updatedAt.toISOString() } : {}),
          ...((kind === 'graded' || kind === 'reference') && durationMs >= hlsMinDurationMs
            ? { hls: true }
            : {}),
        });
        const lock = createHash('sha256')
          .update(id + type + JSON.stringify(params))
          .digest('hex');
        await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${lock}, 0))`;
        const existing = await tx.mediaJob.findFirst({
          where: {
            targetId: id,
            targetType: 'VERSION',
            type,
            params: { equals: params },
            status: { in: ['QUEUED', 'RUNNING', 'SUCCEEDED'] },
          },
          orderBy: { createdAt: 'desc' },
        });
        return (
          existing ??
          tx.mediaJob.create({ data: { targetId: id, targetType: 'VERSION', type, params } })
        );
      },
      { timeout: 15000 },
    );
    return this.dto(job);
  }

  async get(id: string, jobId: string) {
    const version = await this.versions.find(this.db, id);
    const job = await this.db.mediaJob.findFirst({
      where: {
        id: jobId,
        targetId: id,
        targetType: 'VERSION',
        type: { in: ['ROUGH_PREVIEW', 'GRADED_PROXY', 'MASTER_EXPORT'] },
      },
    });
    if (
      !job ||
      (job.type === 'MASTER_EXPORT' && !this.actor.user.permissions.includes('version:export'))
    )
      throw renderMissing();
    const params = editorJobParams.safeParse(job.params);
    if (!params.success || params.data.master) throw renderMissing();
    await assertPickedTimelineAssets(this.db, this.actor, version.projectId, params.data.timeline);
    return this.dto(job);
  }

  private async dto(job: MediaJob) {
    const exportJob = job.type === 'MASTER_EXPORT';
    return {
      id: job.id,
      kind: exportJob
        ? ('export' as const)
        : job.type === 'GRADED_PROXY'
          ? ('graded' as const)
          : ('preview' as const),
      status: job.status,
      progress: job.progress,
      errorMessage: job.errorMessage,
      url:
        job.status === 'SUCCEEDED'
          ? await this.store.signRead(editorRenderKey(job), exportJob ? '剪辑导出.mp4' : undefined)
          : null,
    };
  }
}
