import { type MasterSpec, Prisma, type PrismaClient } from '@prisma/client';
import {
  ErrorCode,
  type MasterRenderDto,
  type MasterSpecDto,
  masterEncodingSchema,
  masterListQuerySchema,
  masterRenderDtoSchema,
  masterSpecDtoSchema,
  masterSpecInputSchema,
  masterSpecUpdateSchema,
  timelineSchema,
} from '@video/contracts';
import { z } from 'zod';

import type { AssetStorage } from '../../shared/asset-storage.js';
import { editorJobParams } from '../../shared/editor-render.js';
import { AppError, notFound } from '../../shared/http.js';
import { timelineHash } from '../../shared/master-state.js';
import { visibleProjects } from '../../shared/visibility.js';
import type { Principal } from '../auth/identity.js';
import { renderInputs } from '../versions/editor-render.service.js';
import { VersionsService } from '../versions/versions.service.js';

const details = {
  job: { select: { progress: true, errorMessage: true, params: true } },
  spec: { select: { displayName: true, container: true } },
  version: { select: { projectId: true, title: true, versionNo: true } },
} satisfies Prisma.MasterRenderInclude;
type Render = Prisma.MasterRenderGetPayload<{ include: typeof details }>;
const conflict = (message: string) => new AppError(409, ErrorCode.CONFLICT, message);
const stamp = (date: Date | null) => date?.toISOString() ?? null;
const active = ['PENDING', 'RENDERING'] as const;

function renderDto({ job, version, spec, ...row }: Render): MasterRenderDto {
  return masterRenderDtoSchema.parse({
    ...row,
    projectId: version.projectId,
    versionTitle: version.title,
    versionNo: version.versionNo,
    specName: spec.displayName,
    progress: job?.progress ?? 0,
    errorMessage: job?.errorMessage ?? null,
    sizeBytes: row.sizeBytes?.toString() ?? null,
    stale: row.status === 'SUPERSEDED',
    renderedAt: stamp(row.renderedAt),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  });
}

function specDto(row: MasterSpec): MasterSpecDto {
  return masterSpecDtoSchema.parse({
    ...row,
    createdAt: stamp(row.createdAt),
    updatedAt: stamp(row.updatedAt),
    deletedAt: stamp(row.deletedAt),
  });
}

function validateEncoding(
  spec: Pick<
    MasterSpec,
    'container' | 'audioCodec' | 'videoCodec' | 'bitDepth' | 'colorSpace' | 'sampleRate'
  >,
) {
  if (spec.container === 'mp4' && spec.audioCodec === 'pcm')
    throw new AppError(400, ErrorCode.VALIDATION_FAILED, 'PCM 音频请选择 MOV 或 MKV 封装');
  if (spec.videoCodec === 'prores' && (spec.container !== 'mov' || spec.bitDepth !== 10))
    throw new AppError(400, ErrorCode.VALIDATION_FAILED, 'ProRes 请选择 MOV 和 10 位色深');
  // The bundled FFmpeg AAC encoder lists these rates with -h encoder=aac.
  const aacSampleRates = [
    7350, 8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000, 64000, 88200, 96000,
  ];
  if (spec.audioCodec === 'aac' && !aacSampleRates.includes(spec.sampleRate))
    throw new AppError(
      400,
      ErrorCode.VALIDATION_FAILED,
      'AAC 采样率须为 ' + aacSampleRates.join('、') + ' Hz 中的一项',
    );
}

export class MastersService {
  private readonly versions: VersionsService;

  constructor(
    private readonly db: PrismaClient,
    private readonly store: AssetStorage,
    private readonly actor: Principal,
  ) {
    this.versions = new VersionsService(db, store, actor);
  }

  private scope() {
    return {
      deletedAt: null,
      version: { deletedAt: null, project: visibleProjects(this.actor) },
    } satisfies Prisma.MasterRenderWhereInput;
  }

  private async find(tx: Prisma.TransactionClient, id: string) {
    const row = await tx.masterRender.findFirst({
      where: { ...this.scope(), id },
      include: details,
    });
    if (!row) throw notFound();
    return row;
  }

  async specs() {
    const rows = await this.db.masterSpec.findMany({
      where: { deletedAt: null, kind: 'MASTER' },
      orderBy: [{ builtin: 'desc' }, { code: 'asc' }],
    });
    return rows.map(specDto);
  }

  async versionOptions(keyword?: string) {
    const scope = visibleProjects(this.actor);
    const rows = await this.db.videoVersion.findMany({
      where: {
        deletedAt: null,
        project: scope,
        OR: keyword
          ? [
              { title: { contains: keyword, mode: 'insensitive' } },
              { project: { ...scope, name: { contains: keyword, mode: 'insensitive' } } },
            ]
          : undefined,
      },
      select: {
        id: true,
        title: true,
        versionNo: true,
        projectId: true,
        project: { select: { name: true } },
      },
      orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
      take: 75,
    });
    return rows.map(({ project, ...row }) => ({ ...row, projectName: project.name }));
  }

  async createSpec(input: z.infer<typeof masterSpecInputSchema>) {
    this.validateSpec(input);
    try {
      return specDto(await this.db.masterSpec.create({ data: input }));
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
        throw conflict('该规格编码已使用');
      throw error;
    }
  }

  private validateSpec(input: z.infer<typeof masterSpecInputSchema>) {
    if (input.kind !== 'MASTER')
      throw new AppError(501, ErrorCode.VALIDATION_FAILED, '平台变体规格将在发布切片支持');
    validateEncoding(input);
  }

  private editSpec<T>(
    id: string,
    edit: (tx: Prisma.TransactionClient, row: MasterSpec) => Promise<T>,
  ) {
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "master_specs" WHERE "id" = ${id}::uuid FOR UPDATE`;
      const row = await tx.masterSpec.findFirst({ where: { id, deletedAt: null, kind: 'MASTER' } });
      if (!row) throw notFound();
      if (row.builtin) throw conflict('内置规格为只读');
      return edit(tx, row);
    });
  }

  async updateSpec(id: string, input: z.infer<typeof masterSpecUpdateSchema>) {
    try {
      return await this.editSpec(id, async (tx, row) => {
        this.validateSpec(masterSpecInputSchema.strip().parse({ ...row, ...input }));
        const updated = await tx.masterSpec.update({ where: { id }, data: input });
        if (
          JSON.stringify(masterEncodingSchema.parse(row)) !==
          JSON.stringify(masterEncodingSchema.parse(updated))
        )
          await tx.masterRender.updateMany({
            where: { specId: id, status: 'READY', deletedAt: null },
            data: { status: 'SUPERSEDED' },
          });
        return specDto(updated);
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
        throw conflict('该规格编码已使用');
      throw error;
    }
  }

  deleteSpec(id: string) {
    return this.editSpec(id, async (tx) => {
      await tx.masterSpec.update({ where: { id }, data: { deletedAt: new Date() } });
      return { affected: 1 };
    });
  }

  async list(query: z.infer<typeof masterListQuerySchema>) {
    if (query.versionId) await this.versions.find(this.db, query.versionId);
    const where = {
      ...this.scope(),
      versionId: query.versionId,
      specId: query.specId,
      status: query.status,
    };
    const [rows, total] = await this.db.$transaction(
      [
        this.db.masterRender.findMany({
          where,
          include: details,
          skip: (query.page - 1) * query.pageSize,
          take: query.pageSize,
          orderBy: [{ [query.sortBy]: query.sortOrder }, { id: 'asc' }],
        }),
        this.db.masterRender.count({ where }),
      ],
      { isolationLevel: 'RepeatableRead' },
    );
    return { items: rows.map(renderDto), total };
  }

  private async sign(row: Render) {
    if (!row.storageKey || (row.status !== 'READY' && row.status !== 'SUPERSEDED')) return null;
    const suffix = row.storageKey.split('.').at(-1) ?? row.spec.container;
    return {
      url: await this.store.signRead(
        row.storageKey,
        row.version.title + ' - ' + row.spec.displayName + '.' + suffix,
      ),
      expiresAt: new Date(Date.now() + 300000).toISOString(),
    };
  }

  async get(id: string) {
    const row = await this.find(this.db, id);
    return { ...renderDto(row), download: await this.sign(row) };
  }

  async download(id: string) {
    const row = await this.find(this.db, id);
    const download = await this.sign(row);
    if (!download) throw conflict('母版文件尚不可下载');
    return download;
  }

  async delete(id: string) {
    return this.db.$transaction(async (tx) => {
      await this.find(tx, id);
      await tx.$queryRaw`SELECT "id" FROM "master_renders" WHERE "id" = ${id}::uuid FOR UPDATE`;
      const row = await this.find(tx, id);
      if (row.status === 'PENDING' || row.status === 'RENDERING') throw conflict('母版渲染进行中');
      await tx.masterRender.update({ where: { id }, data: { deletedAt: new Date() } });
      return { affected: 1 };
    });
  }

  submit(id: string, requested: readonly string[]) {
    return this.versions.transact(id, async (tx, version) => {
      const ids = [...new Set(requested)].sort();
      await tx.$queryRaw`SELECT "id" FROM "master_specs" WHERE "id" = ANY(${ids}::uuid[]) ORDER BY "id" FOR SHARE`;
      const specs = await tx.masterSpec.findMany({
        where: { id: { in: ids }, deletedAt: null, kind: 'MASTER' },
        orderBy: { id: 'asc' },
      });
      if (specs.length !== ids.length) throw notFound();
      const timeline = timelineSchema.parse(version.cutList);
      if (!timeline.durationMs)
        throw new AppError(400, ErrorCode.TIMELINE_INVALID, '添加素材后才能渲染母版');
      await this.versions.validate(tx, version.projectId, timeline);
      const inputs = await renderInputs(tx, this.actor, id, timeline, true, true);
      const hash = timelineHash(timeline);
      const rows = [];
      for (const spec of specs) {
        const encoding = masterEncodingSchema.parse(spec);
        const existing = await tx.masterRender.findFirst({
          where: {
            versionId: id,
            specId: spec.id,
            sourceTimelineHash: hash,
            deletedAt: null,
            status: { in: [...active, 'READY', 'SUPERSEDED'] },
            job: {
              AND: [
                { params: { path: ['master', 'encoding'], equals: encoding } },
                { params: { path: ['grades'], equals: inputs.grades } },
              ],
            },
          },
          include: details,
          orderBy: { createdAt: 'desc' },
        });
        if (existing) {
          const reusable =
            existing.status === 'SUPERSEDED'
              ? await tx.masterRender.update({
                  where: { id: existing.id },
                  data: { status: 'READY' },
                  include: details,
                })
              : existing;
          rows.push(renderDto(reusable));
          continue;
        }
        const created = await tx.masterRender.create({
          data: {
            specId: spec.id,
            versionId: id,
            sourceTimelineHash: hash,
            createdById: this.actor.user.id,
          },
        });
        const scale = Math.min(encoding.width / timeline.width, encoding.height / timeline.height);
        const params = editorJobParams.parse({
          ...inputs,
          timeline,
          startMs: 0,
          durationMs: timeline.durationMs,
          width: Math.max(2, 2 * Math.floor((timeline.width * scale) / 2)),
          height: Math.max(2, 2 * Math.floor((timeline.height * scale) / 2)),
          master: { id: created.id, encoding },
        });
        const job = await tx.mediaJob.create({
          data: { targetId: id, targetType: 'VERSION', type: 'MASTER_EXPORT', params },
        });
        rows.push(
          renderDto(
            await tx.masterRender.update({
              where: { id: created.id },
              data: { jobId: job.id },
              include: details,
            }),
          ),
        );
      }
      return rows;
    });
  }
}
