import type { PrismaClient } from '@prisma/client';
import {
  affectedAssetsSchema,
  editorVersionParamSchema,
  errorEnvelopeSchema,
  masterDetailSchema,
  masterDownloadDtoSchema,
  masterListQuerySchema,
  masterPageSchema,
  masterRenderDtoSchema,
  masterRenderInputSchema,
  masterSpecDtoSchema,
  masterSpecInputSchema,
  masterSpecUpdateSchema,
  masterVersionOptionsSchema,
  masterVersionSearchSchema,
  successEnvelope,
} from '@video/contracts';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';

import type { AssetStorage } from '../../shared/asset-storage.js';
import { bearerSecurity, envelope } from '../../shared/http.js';
import { authenticate, principalOf, requirePermission } from '../auth/auth.routes.js';
import type { AuthService } from '../auth/auth.service.js';
import { MastersService } from './masters.service.js';

const schema = { tags: ['masters'], security: bearerSecurity };
const byId = { ...schema, params: editorVersionParamSchema };
const errors = {
  400: errorEnvelopeSchema,
  401: errorEnvelopeSchema,
  403: errorEnvelopeSchema,
  404: errorEnvelopeSchema,
  409: errorEnvelopeSchema,
  501: errorEnvelopeSchema,
};
const read = requirePermission('master:read');
const create = requirePermission('master:create');
const remove = requirePermission('master:delete');
const write = requirePermission('master:spec_write');

export const masterRoutes: FastifyPluginAsyncZod<{
  db: PrismaClient;
  store: AssetStorage;
  auth: AuthService;
}> = (app, { db, store, auth }) => {
  const service = (request: FastifyRequest) => new MastersService(db, store, principalOf(request));
  app.addHook('preHandler', authenticate(auth));

  app.get(
    '/master-specs',
    {
      preHandler: read,
      schema: {
        ...schema,
        summary: '母版规格列表',
        response: { 200: successEnvelope(masterSpecDtoSchema.array()), ...errors },
      },
    },
    async (r) => envelope(r, await service(r).specs()),
  );
  app.post(
    '/master-specs',
    {
      preHandler: write,
      schema: {
        ...schema,
        summary: '新建母版规格',
        body: masterSpecInputSchema,
        response: { 201: successEnvelope(masterSpecDtoSchema), ...errors },
      },
    },
    async (r, reply) => reply.code(201).send(envelope(r, await service(r).createSpec(r.body))),
  );
  app.put(
    '/master-specs/:id',
    {
      preHandler: write,
      schema: {
        ...byId,
        summary: '更新自定义母版规格',
        body: masterSpecUpdateSchema,
        response: { 200: successEnvelope(masterSpecDtoSchema), ...errors },
      },
    },
    async (r) => envelope(r, await service(r).updateSpec(r.params.id, r.body)),
  );
  app.delete(
    '/master-specs/:id',
    {
      preHandler: write,
      schema: {
        ...byId,
        summary: '软删自定义母版规格',
        response: { 200: successEnvelope(affectedAssetsSchema), ...errors },
      },
    },
    async (r) => envelope(r, await service(r).deleteSpec(r.params.id)),
  );

  app.get(
    '/masters',
    {
      preHandler: read,
      schema: {
        ...schema,
        summary: '母版库',
        querystring: masterListQuerySchema,
        response: { 200: successEnvelope(masterPageSchema), ...errors },
      },
    },
    async (r) => envelope(r, await service(r).list(r.query)),
  );
  app.get(
    '/masters/versions',
    {
      preHandler: read,
      schema: {
        ...schema,
        summary: '查找可见版本',
        querystring: masterVersionSearchSchema,
        response: { 200: successEnvelope(masterVersionOptionsSchema), ...errors },
      },
    },
    async (r) => envelope(r, await service(r).versionOptions(r.query.keyword)),
  );
  app.get(
    '/versions/:id/masters',
    {
      preHandler: read,
      schema: {
        ...byId,
        summary: '按版本查看母版',
        querystring: masterListQuerySchema.omit({ versionId: true }),
        response: { 200: successEnvelope(masterPageSchema), ...errors },
      },
    },
    async (r) => envelope(r, await service(r).list({ ...r.query, versionId: r.params.id })),
  );
  app.post(
    '/versions/:id/masters',
    {
      preHandler: create,
      schema: {
        ...byId,
        summary: '按规格批量渲染母版',
        body: masterRenderInputSchema,
        response: { 202: successEnvelope(masterRenderDtoSchema.array()), ...errors },
      },
    },
    async (r, reply) =>
      reply.code(202).send(envelope(r, await service(r).submit(r.params.id, r.body.specIds))),
  );
  app.get(
    '/masters/:id',
    {
      preHandler: read,
      schema: {
        ...byId,
        summary: '母版详情',
        response: { 200: successEnvelope(masterDetailSchema), ...errors },
      },
    },
    async (r) => envelope(r, await service(r).get(r.params.id)),
  );
  app.post(
    '/masters/:id/download-url',
    {
      preHandler: read,
      schema: {
        ...byId,
        summary: '签发母版限时下载链接',
        response: { 200: successEnvelope(masterDownloadDtoSchema), ...errors },
      },
    },
    async (r) => envelope(r, await service(r).download(r.params.id)),
  );
  app.delete(
    '/masters/:id',
    {
      preHandler: remove,
      schema: {
        ...byId,
        summary: '软删母版并保留文件',
        response: { 200: successEnvelope(affectedAssetsSchema), ...errors },
      },
    },
    async (r) => envelope(r, await service(r).delete(r.params.id)),
  );
  return Promise.resolve();
};
