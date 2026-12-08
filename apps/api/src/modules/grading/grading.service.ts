import type { ColorGrade as GradeRow, Prisma, PrismaClient } from '@prisma/client';
import {
  type ColorGrade,
  ErrorCode,
  type SaveColorGrades,
  type Timeline,
  timelineSchema,
} from '@video/contracts';

import type { AssetStorage } from '../../shared/asset-storage.js';
import { AppError } from '../../shared/http.js';
import { supersedeVersionMasters } from '../../shared/master-state.js';
import type { Principal } from '../auth/identity.js';
import { VersionsService } from '../versions/versions.service.js';
import { resolveLuts } from './luts.js';

function gradeableRefs(timeline: Timeline) {
  return timeline.tracks.flatMap((track) =>
    track.type === 'video' ? track.clips.map((clip) => clip.ref) : [],
  );
}

export function gradeRows(timeline: Timeline, versionId: string) {
  return {
    versionId,
    deletedAt: null,
    OR: [{ scope: 'GLOBAL' }, { scope: 'CLIP', clipRef: { in: gradeableRefs(timeline) } }],
  } satisfies Prisma.ColorGradeWhereInput;
}

function gradeValue(row: GradeRow): ColorGrade {
  return {
    scope: row.scope,
    clipRef: row.clipRef,
    order: row.order,
    exposure: row.exposure,
    contrast: row.contrast,
    saturation: row.saturation,
    brightness: row.brightness,
    temperature: row.temperature,
    tint: row.tint,
    shadows: { hue: row.shadowsHue, sat: row.shadowsSat, light: row.shadowsLight },
    midtones: { hue: row.midtonesHue, sat: row.midtonesSat, light: row.midtonesLight },
    highlights: { hue: row.highlightsHue, sat: row.highlightsSat, light: row.highlightsLight },
    lutAssetId: row.lutAssetId,
    lutIntensity: row.lutIntensity,
  };
}

function gradeData(versionId: string, grade: ColorGrade) {
  const { shadows, midtones, highlights, ...value } = grade;
  return {
    ...value,
    versionId,
    clipRef: value.clipRef ?? null,
    lutAssetId: value.lutAssetId ?? null,
    shadowsHue: shadows.hue,
    shadowsSat: shadows.sat,
    shadowsLight: shadows.light,
    midtonesHue: midtones.hue,
    midtonesSat: midtones.sat,
    midtonesLight: midtones.light,
    highlightsHue: highlights.hue,
    highlightsSat: highlights.sat,
    highlightsLight: highlights.light,
  };
}

export async function loadGrades(tx: Prisma.TransactionClient, where: Prisma.ColorGradeWhereInput) {
  const rows = await tx.colorGrade.findMany({
    where,
    orderBy: [{ scope: 'asc' }, { clipRef: 'asc' }, { order: 'asc' }, { id: 'asc' }],
  });
  return rows.map(gradeValue);
}

export class GradingService {
  private readonly versions: VersionsService;

  constructor(
    private readonly db: PrismaClient,
    private readonly store: AssetStorage,
    private readonly actor: Principal,
  ) {
    this.versions = new VersionsService(db, store, actor);
  }

  list(id: string) {
    return this.db.$transaction(
      async (tx) => {
        const version = await this.versions.find(tx, id);
        const grades = await loadGrades(tx, gradeRows(timelineSchema.parse(version.cutList), id));
        await resolveLuts(tx, this.actor, grades);
        return { grades, updatedAt: version.updatedAt.toISOString() };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  save(id: string, { grades, updatedAt }: SaveColorGrades) {
    return this.versions.edit(id, async (tx, version) => {
      if (Date.parse(updatedAt) !== version.updatedAt.valueOf())
        throw new AppError(409, ErrorCode.TIMELINE_CONFLICT, '时间线或调色参数已更新，请重新载入');
      const timeline = timelineSchema.parse(version.cutList);
      const where = gradeRows(timeline, id);
      const refs = new Set(gradeableRefs(timeline));
      const positions = new Set<string>();
      for (const grade of grades) {
        if (grade.scope === 'CLIP' && !refs.has(grade.clipRef ?? ''))
          throw new AppError(400, ErrorCode.TIMELINE_INVALID, '调色片段不在此版本的视频轨上');
        const position = JSON.stringify([grade.scope, grade.clipRef ?? null, grade.order]);
        if (positions.has(position))
          throw new AppError(400, ErrorCode.VALIDATION_FAILED, '同一范围内的调色顺序必须唯一');
        positions.add(position);
      }
      await resolveLuts(tx, this.actor, grades, true);
      const before = await loadGrades(tx, where);
      const updated = new Date(Math.max(Date.now(), version.updatedAt.valueOf() + 1));
      await tx.colorGrade.updateMany({ where, data: { deletedAt: updated } });
      if (grades.length)
        await tx.colorGrade.createMany({ data: grades.map((grade) => gradeData(id, grade)) });
      await tx.videoVersion.update({
        where: { id },
        data: { gradeDirty: true, updatedAt: updated },
      });
      const after = await loadGrades(tx, where);
      if (JSON.stringify(before) !== JSON.stringify(after)) await supersedeVersionMasters(tx, id);
      await tx.auditLog.create({
        data: {
          actorId: this.actor.user.id,
          action: 'version.grades.save',
          targetType: 'VideoVersion',
          targetId: id,
          before,
          after,
        },
      });
      return { grades: after, updatedAt: updated.toISOString() };
    });
  }

  async preview(id: string) {
    const version = await this.versions.find(this.db, id);
    return {
      url: version.gradedProxyKey ? await this.store.signRead(version.gradedProxyKey) : null,
      gradeDirty: version.gradeDirty,
      updatedAt: version.updatedAt.toISOString(),
    };
  }
}
