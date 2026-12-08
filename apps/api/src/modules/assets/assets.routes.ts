import type { PrismaClient } from '@prisma/client';
import {
  PermissionCode,
  addAssetTagsSchema,
  affectedAssetsSchema,
  assetDtoSchema,
  assetIdsSchema,
  assetListQuerySchema,
  assetStatusDtoSchema,
  assetUpdateSchema,
  assetsPageSchema,
  completeUploadDtoSchema,
  completeUploadInputSchema,
  dedupCheckDtoSchema,
  dedupCheckInputSchema,
  errorEnvelopeSchema,
  idParamSchema,
  successEnvelope,
  uploadTicketDtoSchema,
  uploadTicketInputSchema,
  uploadedPartsDtoSchema,
} from '@video/contracts';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';

import type { AssetStorage } from '../../shared/asset-storage.js';
import { bearerSecurity, envelope, requestAudit } from '../../shared/http.js';
import { authenticate, principalOf, requirePermission } from '../auth/auth.routes.js';
import type { AuthService } from '../auth/auth.service.js';
import { AssetsService } from './assets.service.js';
import { UploadService } from './upload.service.js';

const errors = {
  400: errorEnvelopeSchema,
  401: errorEnvelopeSchema,
  403: errorEnvelopeSchema,
  404: errorEnvelopeSchema,
  409: errorEnvelopeSchema,
  503: errorEnvelopeSchema,
};
const common = { tags: ['assets'], security: bearerSecurity };
const read = requirePermission(PermissionCode['asset:read']);
const upload = requirePermission(PermissionCode['asset:upload']);
const write = requirePermission(PermissionCode['asset:write']);
const remove = requirePermission(PermissionCode['asset:delete']);

export const assetRoutes: FastifyPluginAsyncZod<{
  db: PrismaClient;
  auth: AuthService;
  store: AssetStorage;
}> = (app, { db, auth, store }) => {
  const library = (request: FastifyRequest) => new AssetsService(db, store, principalOf(request));
  const tickets = (request: FastifyRequest) => new UploadService(db, store, principalOf(request));
  app.addHook('preHandler', authenticate(auth));

  app.post(
    '/dedup-check',
    {
      preHandler: [upload, read],
      schema: {
        ...common,
        summary: '复用可见且已就绪的相同素材',
        body: dedupCheckInputSchema,
        response: { 200: successEnvelope(dedupCheckDtoSchema), ...errors },
      },
    },
    async (request) => envelope(request, await library(request).dedup(request.body.checksum)),
  );

  app.post(
    '/upload-tickets',
    {
      preHandler: upload,
      schema: {
        ...common,
        summary: '签发或刷新对象存储分片票据',
        body: uploadTicketInputSchema,
        response: { 200: successEnvelope(uploadTicketDtoSchema), ...errors },
      },
    },
    async (request) => envelope(request, await tickets(request).ticket(request.body)),
  );

  app.get(
    '/upload-tickets/:id/parts',
    {
      preHandler: upload,
      schema: {
        ...common,
        summary: '查询存储端已上传分片',
        params: idParamSchema,
        response: { 200: successEnvelope(uploadedPartsDtoSchema), ...errors },
      },
    },
    async (request) => envelope(request, await tickets(request).parts(request.params.id)),
  );

  app.post(
    '/upload-tickets/:id/complete',
    {
      preHandler: upload,
      schema: {
        ...common,
        summary: '确认分片并提交异步合并和处理',
        params: idParamSchema,
        body: completeUploadInputSchema,
        response: { 202: successEnvelope(completeUploadDtoSchema), ...errors },
      },
    },
    async (request, reply) => {
      const result = await tickets(request).complete(
        request.params.id,
        request.body.parts,
        requestAudit(request),
      );
      return reply.code(202).send(envelope(request, result));
    },
  );

  app.get(
    '/',
    {
      prefixTrailingSlash: 'both',
      preHandler: read,
      schema: {
        ...common,
        summary: '浏览可见素材',
        querystring: assetListQuerySchema,
        response: { 200: successEnvelope(assetsPageSchema), ...errors },
      },
    },
    async (request) => envelope(request, await library(request).list(request.query)),
  );

  app.get(
    '/:id',
    {
      preHandler: read,
      schema: {
        ...common,
        summary: '素材详情与预签名读地址',
        params: idParamSchema,
        response: { 200: successEnvelope(assetDtoSchema), ...errors },
      },
    },
    async (request) => envelope(request, await library(request).get(request.params.id)),
  );

  app.get(
    '/:id/status',
    {
      preHandler: read,
      schema: {
        ...common,
        summary: '素材处理进度和失败原因',
        params: idParamSchema,
        response: { 200: successEnvelope(assetStatusDtoSchema), ...errors },
      },
    },
    async (request) => envelope(request, await library(request).status(request.params.id)),
  );

  app.patch(
    '/:id',
    {
      preHandler: write,
      schema: {
        ...common,
        summary: '编辑素材和可见性',
        params: idParamSchema,
        body: assetUpdateSchema,
        response: { 200: successEnvelope(assetDtoSchema), ...errors },
      },
    },
    async (request) =>
      envelope(
        request,
        await library(request).update(request.params.id, request.body, requestAudit(request)),
      ),
  );

  app.delete(
    '/:id',
    {
      preHandler: remove,
      schema: {
        ...common,
        summary: '软删除素材',
        params: idParamSchema,
        response: { 200: successEnvelope(affectedAssetsSchema), ...errors },
      },
    },
    async (request) =>
      envelope(request, await library(request).remove([request.params.id], requestAudit(request))),
  );

  app.post(
    '/bulk-tags',
    {
      preHandler: write,
      schema: {
        ...common,
        summary: '为已选素材追加标签',
        body: addAssetTagsSchema,
        response: { 200: successEnvelope(affectedAssetsSchema), ...errors },
      },
    },
    async (request) =>
      envelope(
        request,
        await library(request).addTags(
          request.body.assetIds,
          request.body.tags,
          requestAudit(request),
        ),
      ),
  );

  app.post(
    '/bulk-delete',
    {
      preHandler: remove,
      schema: {
        ...common,
        summary: '批量软删除素材',
        body: assetIdsSchema,
        response: { 200: successEnvelope(affectedAssetsSchema), ...errors },
      },
    },
    async (request) =>
      envelope(
        request,
        await library(request).remove(request.body.assetIds, requestAudit(request)),
      ),
  );

  app.post(
    '/:id/regenerate-proxy',
    {
      preHandler: write,
      schema: {
        ...common,
        summary: '提交异步代理重建任务',
        params: idParamSchema,
        response: { 202: successEnvelope(assetStatusDtoSchema), ...errors },
      },
    },
    async (request, reply) => {
      const result = await library(request).regenerate(request.params.id, requestAudit(request));
      return reply.code(202).send(envelope(request, result));
    },
  );
  return Promise.resolve();
};
