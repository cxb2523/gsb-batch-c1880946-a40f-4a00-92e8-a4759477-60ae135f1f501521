import type { PrismaClient } from '@prisma/client';
import {
  PermissionCode,
  affectedAssetsSchema,
  colorGradesDtoSchema,
  editorAssetsPageSchema,
  editorAssetsQuerySchema,
  editorLockDtoSchema,
  editorRenderParamSchema,
  editorRenderResultSchema,
  editorSnapshotParamSchema,
  editorVersionParamSchema,
  errorEnvelopeSchema,
  gradePreviewDtoSchema,
  renderPreviewInputSchema,
  rollbackTimelineInputSchema,
  saveColorGradesSchema,
  saveTimelineInputSchema,
  saveTimelineResultSchema,
  snapshotDtoSchema,
  successEnvelope,
  timelineDtoSchema,
  timelineSnapshotListSchema,
  versionDtoSchema,
} from '@video/contracts';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';

import type { AssetStorage } from '../../shared/asset-storage.js';
import { AppError, bearerSecurity, envelope } from '../../shared/http.js';
import { authenticate, principalOf, requirePermission } from '../auth/auth.routes.js';
import type { AuthService } from '../auth/auth.service.js';
import { GradingService } from '../grading/grading.service.js';
import { EditorRenderService } from './editor-render.service.js';
import { VersionsService } from './versions.service.js';

export const editorOptions = {
  tags: ['editor'],
  security: bearerSecurity,
  params: editorVersionParamSchema,
};
export const editorErrors = {
  400: errorEnvelopeSchema,
  401: errorEnvelopeSchema,
  403: errorEnvelopeSchema,
  404: errorEnvelopeSchema,
  409: errorEnvelopeSchema,
  422: errorEnvelopeSchema,
  501: errorEnvelopeSchema,
};
export const readVersion = requirePermission(PermissionCode['version:read']);
export const addVersion = requirePermission(PermissionCode['version:create']);
const editVersion = requirePermission(PermissionCode['version:edit']);
const exportVersion = requirePermission(PermissionCode['version:export']);
const writeGrade = requirePermission(PermissionCode['grade:write']);
const previewGrade = requirePermission(PermissionCode['grade:preview']);
const saved = { 200: successEnvelope(saveTimelineResultSchema), ...editorErrors };
const render = { 202: successEnvelope(editorRenderResultSchema), ...editorErrors };
const lock = { 200: successEnvelope(editorLockDtoSchema), ...editorErrors };

export const versionRoutes: FastifyPluginAsyncZod<{
  db: PrismaClient;
  auth: AuthService;
  store: AssetStorage;
}> = (app, { db, auth, store }) => {
  const versions = (request: FastifyRequest) =>
    new VersionsService(db, store, principalOf(request));
  const renders = (request: FastifyRequest) =>
    new EditorRenderService(db, store, principalOf(request));
  const grades = (request: FastifyRequest) => new GradingService(db, store, principalOf(request));
  app.addHook('preHandler', authenticate(auth));

  app.get(
    '/:id',
    {
      preHandler: readVersion,
      schema: {
        ...editorOptions,
        summary: '版本详情',
        response: { 200: successEnvelope(versionDtoSchema), ...editorErrors },
      },
    },
    async (request) => envelope(request, await versions(request).get(request.params.id)),
  );
  app.get(
    '/:id/timeline',
    {
      preHandler: readVersion,
      schema: {
        ...editorOptions,
        summary: '加载时间线',
        response: { 200: successEnvelope(timelineDtoSchema), ...editorErrors },
      },
    },
    async (request) => envelope(request, await versions(request).timeline(request.params.id)),
  );
  app.put(
    '/:id/timeline',
    {
      preHandler: editVersion,
      schema: {
        ...editorOptions,
        summary: '保存时间线和快照',
        body: saveTimelineInputSchema,
        response: saved,
      },
    },
    async (request) =>
      envelope(request, await versions(request).save(request.params.id, request.body)),
  );
  app.get(
    '/:id/picked-assets',
    {
      preHandler: readVersion,
      schema: {
        ...editorOptions,
        summary: '加载项目精选池',
        querystring: editorAssetsQuerySchema,
        response: { 200: successEnvelope(editorAssetsPageSchema), ...editorErrors },
      },
    },
    async (request) =>
      envelope(request, await versions(request).picked(request.params.id, request.query)),
  );
  app.get(
    '/:id/snapshots',
    {
      preHandler: readVersion,
      schema: {
        ...editorOptions,
        summary: '查看剪辑快照历史',
        response: { 200: successEnvelope(timelineSnapshotListSchema), ...editorErrors },
      },
    },
    async (request) => envelope(request, await versions(request).snapshots(request.params.id)),
  );
  app.get(
    '/:id/snapshots/:sid',
    {
      preHandler: readVersion,
      schema: {
        ...editorOptions,
        summary: '查看剪辑快照',
        params: editorSnapshotParamSchema,
        response: { 200: successEnvelope(snapshotDtoSchema), ...editorErrors },
      },
    },
    async (request) =>
      envelope(request, await versions(request).snapshot(request.params.id, request.params.sid)),
  );
  app.post(
    '/:id/snapshots/:sid/rollback',
    {
      preHandler: editVersion,
      schema: {
        ...editorOptions,
        summary: '从快照恢复并保存',
        params: editorSnapshotParamSchema,
        body: rollbackTimelineInputSchema,
        response: saved,
      },
    },
    async (request) =>
      envelope(
        request,
        await versions(request).rollback(
          request.params.id,
          request.params.sid,
          request.body.updatedAt,
        ),
      ),
  );
  app.get(
    '/:id/editor/lock',
    {
      preHandler: readVersion,
      schema: {
        ...editorOptions,
        summary: '读取当前在线编辑者',
        response: { 200: successEnvelope(editorLockDtoSchema.nullable()), ...editorErrors },
      },
    },
    async (request) => envelope(request, await versions(request).activeLock(request.params.id)),
  );
  for (const path of ['lock', 'heartbeat']) {
    app.post(
      '/:id/editor/' + path,
      {
        preHandler: editVersion,
        schema: {
          ...editorOptions,
          summary: path === 'lock' ? '登记剪辑软锁' : '更新剪辑软锁心跳',
          response: lock,
        },
      },
      async (request) => envelope(request, await versions(request).lock(request.params.id)),
    );
  }
  app.delete(
    '/:id/editor/lock',
    {
      preHandler: editVersion,
      schema: {
        ...editorOptions,
        summary: '释放剪辑软锁',
        response: { 200: successEnvelope(affectedAssetsSchema), ...editorErrors },
      },
    },
    async (request) => envelope(request, await versions(request).release(request.params.id)),
  );
  app.post(
    '/:id/render-preview',
    {
      preHandler: editVersion,
      schema: {
        ...editorOptions,
        summary: '队列渲染短片预览',
        body: renderPreviewInputSchema,
        response: render,
      },
    },
    async (request, reply) =>
      reply
        .code(202)
        .send(
          envelope(
            request,
            await renders(request).submit(request.params.id, 'preview', request.body),
          ),
        ),
  );
  app.post(
    '/:id/export-master',
    {
      preHandler: exportVersion,
      schema: { ...editorOptions, summary: '队列导出剪辑 MP4', response: render },
    },
    async (request, reply) =>
      reply
        .code(202)
        .send(envelope(request, await renders(request).submit(request.params.id, 'export'))),
  );
  app.get(
    '/:id/grades',
    {
      preHandler: [readVersion, writeGrade],
      schema: {
        ...editorOptions,
        summary: '读取当前调色参数',
        response: { 200: successEnvelope(colorGradesDtoSchema), ...editorErrors },
      },
    },
    async (request) => envelope(request, await grades(request).list(request.params.id)),
  );
  app.put(
    '/:id/grades',
    {
      preHandler: [readVersion, writeGrade],
      schema: {
        ...editorOptions,
        summary: '保存全局与片段调色',
        body: saveColorGradesSchema,
        response: { 200: successEnvelope(colorGradesDtoSchema), ...editorErrors },
      },
    },
    async (request) =>
      envelope(request, await grades(request).save(request.params.id, request.body)),
  );
  app.get(
    '/:id/grade-preview',
    {
      preHandler: readVersion,
      schema: {
        ...editorOptions,
        summary: '读取最近的带调色预览',
        response: { 200: successEnvelope(gradePreviewDtoSchema), ...editorErrors },
      },
    },
    async (request) => envelope(request, await grades(request).preview(request.params.id)),
  );
  app.post(
    '/:id/grade-preview',
    {
      preHandler: [readVersion, previewGrade],
      schema: { ...editorOptions, summary: '生成带调色预览', response: render },
    },
    async (request, reply) =>
      reply
        .code(202)
        .send(envelope(request, await renders(request).submit(request.params.id, 'graded'))),
  );
  app.post(
    '/:id/grade-preview/reference',
    {
      preHandler: [readVersion, previewGrade],
      schema: { ...editorOptions, summary: '生成未调色对照预览', response: render },
    },
    async (request, reply) =>
      reply
        .code(202)
        .send(envelope(request, await renders(request).submit(request.params.id, 'reference'))),
  );
  app.get(
    '/:id/renders/:jobId',
    {
      preHandler: readVersion,
      schema: {
        ...editorOptions,
        summary: '读取剪辑渲染状态',
        params: editorRenderParamSchema,
        response: { 200: successEnvelope(editorRenderResultSchema), ...editorErrors },
      },
    },
    async (request) =>
      envelope(request, await renders(request).get(request.params.id, request.params.jobId)),
  );
  app.route({
    method: ['GET', 'PUT'],
    url: '/:id/envelopes',
    preHandler: editVersion,
    schema: { ...editorOptions, summary: '轨道音量包络 · 即将支持', response: editorErrors },
    handler: async (request) => {
      await versions(request).get(request.params.id);
      throw new AppError(501, 'EDITOR_FEATURE_NOT_IMPLEMENTED', '轨道音量包络即将支持');
    },
  });
  return Promise.resolve();
};
