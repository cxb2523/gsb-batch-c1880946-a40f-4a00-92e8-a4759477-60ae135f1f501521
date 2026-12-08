import type { PrismaClient } from '@prisma/client';
import {
  PermissionCode,
  addProjectAssetsSchema,
  affectedAssetsSchema,
  batchUpdateAssetsSchema,
  createVersionSchema,
  errorEnvelopeSchema,
  idParamSchema,
  projectAssetListQuerySchema,
  projectAssetParamSchema,
  projectAssetPreviewSchema,
  projectAssetsPageSchema,
  projectBinsSchema,
  projectCreateSchema,
  projectDtoSchema,
  projectListQuerySchema,
  projectsPageSchema,
  sortProgressDtoSchema,
  successEnvelope,
  versionDtoSchema,
  versionListSchema,
} from '@video/contracts';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';

import type { AssetStorage } from '../../shared/asset-storage.js';
import { bearerSecurity, envelope, requestAudit } from '../../shared/http.js';
import { authenticate, principalOf, requirePermission } from '../auth/auth.routes.js';
import type { AuthService } from '../auth/auth.service.js';
import { addVersion, readVersion } from '../versions/versions.routes.js';
import { VersionsService } from '../versions/versions.service.js';
import { ProjectAssetsService } from './project-assets.service.js';
import { ProjectsService } from './projects.service.js';

const errors = {
  400: errorEnvelopeSchema,
  401: errorEnvelopeSchema,
  403: errorEnvelopeSchema,
  404: errorEnvelopeSchema,
  409: errorEnvelopeSchema,
};
const projects = { tags: ['projects'], security: bearerSecurity };
const sorting = { tags: ['sorting'], security: bearerSecurity };
const readProject = requirePermission(PermissionCode['project:read']);
const readBins = requirePermission(PermissionCode['bin:read']);
const writeBins = requirePermission(PermissionCode['bin:write']);
const readLibrary = requirePermission(PermissionCode['asset:read']);
const affected = { 200: successEnvelope(affectedAssetsSchema), ...errors };

export const projectRoutes: FastifyPluginAsyncZod<{
  db: PrismaClient;
  auth: AuthService;
  store: AssetStorage;
}> = (app, { db, auth, store }) => {
  const project = (request: FastifyRequest) => new ProjectsService(db, principalOf(request));
  const assets = (request: FastifyRequest, id: string) =>
    new ProjectAssetsService(db, store, principalOf(request), id);
  app.addHook('preHandler', authenticate(auth));

  app.get(
    '/',
    {
      prefixTrailingSlash: 'both',
      preHandler: readProject,
      schema: {
        ...projects,
        summary: '可见项目列表',
        querystring: projectListQuerySchema,
        response: { 200: successEnvelope(projectsPageSchema), ...errors },
      },
    },
    async (request) => envelope(request, await project(request).list(request.query)),
  );

  app.post(
    '/',
    {
      prefixTrailingSlash: 'both',
      preHandler: requirePermission(PermissionCode['project:create']),
      schema: {
        ...projects,
        summary: '创建项目',
        body: projectCreateSchema,
        response: { 201: successEnvelope(projectDtoSchema), ...errors },
      },
    },
    async (request, reply) =>
      reply.code(201).send(envelope(request, await project(request).create(request.body))),
  );

  app.get(
    '/:id',
    {
      preHandler: readProject,
      schema: {
        ...projects,
        summary: '查看项目',
        params: idParamSchema,
        response: { 200: successEnvelope(projectDtoSchema), ...errors },
      },
    },
    async (request) => envelope(request, await project(request).get(request.params.id)),
  );

  app.get(
    '/:id/assets',
    {
      preHandler: readBins,
      schema: {
        ...sorting,
        summary: '分拣素材列表',
        params: idParamSchema,
        querystring: projectAssetListQuerySchema,
        response: { 200: successEnvelope(projectAssetsPageSchema), ...errors },
      },
    },
    async (request) =>
      envelope(request, await assets(request, request.params.id).list(request.query)),
  );

  app.post(
    '/:id/assets',
    {
      preHandler: [writeBins, readLibrary],
      schema: {
        ...sorting,
        summary: '加入项目素材池',
        params: idParamSchema,
        body: addProjectAssetsSchema,
        response: affected,
      },
    },
    async (request) =>
      envelope(
        request,
        await assets(request, request.params.id).add(request.body.assetIds, requestAudit(request)),
      ),
  );

  app.post(
    '/:id/assets/batch-update',
    {
      preHandler: writeBins,
      schema: {
        ...sorting,
        summary: '批量更新分拣记录',
        params: idParamSchema,
        body: batchUpdateAssetsSchema,
        response: affected,
      },
    },
    async (request) =>
      envelope(
        request,
        await assets(request, request.params.id).update(request.body.items, requestAudit(request)),
      ),
  );

  app.delete(
    '/:id/assets/:assetId',
    {
      preHandler: writeBins,
      schema: {
        ...sorting,
        summary: '移出项目素材池',
        params: projectAssetParamSchema,
        response: affected,
      },
    },
    async (request) =>
      envelope(
        request,
        await assets(request, request.params.id).remove(
          request.params.assetId,
          requestAudit(request),
        ),
      ),
  );

  app.get(
    '/:id/assets/:assetId/preview',
    {
      preHandler: readBins,
      schema: {
        ...sorting,
        summary: '读取素材代理',
        params: projectAssetParamSchema,
        response: { 200: successEnvelope(projectAssetPreviewSchema), ...errors },
      },
    },
    async (request) =>
      envelope(request, await assets(request, request.params.id).preview(request.params.assetId)),
  );

  app.get(
    '/:id/sort-progress',
    {
      preHandler: readBins,
      schema: {
        ...sorting,
        summary: '项目分拣进度',
        params: idParamSchema,
        response: { 200: successEnvelope(sortProgressDtoSchema), ...errors },
      },
    },
    async (request) => envelope(request, await assets(request, request.params.id).progress()),
  );

  app.get(
    '/:id/bins',
    {
      preHandler: readBins,
      schema: {
        ...sorting,
        summary: '项目分箱与计数',
        params: idParamSchema,
        response: { 200: successEnvelope(projectBinsSchema), ...errors },
      },
    },
    async (request) => envelope(request, await assets(request, request.params.id).bins()),
  );
  const versions = (request: FastifyRequest) =>
    new VersionsService(db, store, principalOf(request));
  app.get(
    '/:id/versions',
    {
      preHandler: readVersion,
      schema: {
        ...projects,
        params: idParamSchema,
        summary: '项目版本列表',
        response: { 200: successEnvelope(versionListSchema), ...errors },
      },
    },
    async (request) => envelope(request, await versions(request).list(request.params.id)),
  );
  app.post(
    '/:id/versions',
    {
      preHandler: addVersion,
      schema: {
        ...projects,
        params: idParamSchema,
        body: createVersionSchema,
        summary: '创建剪辑版本',
        response: { 201: successEnvelope(versionDtoSchema), ...errors },
      },
    },
    async (request, reply) =>
      reply
        .code(201)
        .send(
          envelope(request, await versions(request).create(request.params.id, request.body.title)),
        ),
  );
  return Promise.resolve();
};
