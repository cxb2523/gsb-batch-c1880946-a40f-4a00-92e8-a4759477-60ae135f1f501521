import type { PrismaClient } from '@prisma/client';
import {
  ErrorCode,
  type PermissionCode,
  affectedAssetsSchema,
  aiGenerationJobDtoSchema,
  aiGenerationOutputDtoSchema,
  aiJobListQuerySchema,
  aiJobViewSchema,
  aiModelAdminDtoSchema,
  aiModelInputSchema,
  aiModelUpdateSchema,
  aiNodeTypesSchema,
  aiPreviewSchema,
  aiProviderAdminDtoSchema,
  aiProviderModelsSchema,
  aiProviderPatchSchema,
  aiProviderRegistrationSchema,
  aiQueueStatsSchema,
  aiQueueStatusSchema,
  aiRollbackSchema,
  aiWorkflowDtoSchema,
  aiWorkflowImportSchema,
  aiWorkflowInputSchema,
  aiWorkflowListQuerySchema,
  aiWorkflowRevisionDtoSchema,
  aiWorkflowUpdateSchema,
  errorEnvelopeSchema,
  idParamSchema,
  jsonObjectSchema,
  pageOf,
  runAIWorkflowSchema,
  successEnvelope,
  visibleProvenanceSchema,
} from '@video/contracts';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';

import type { AssetStorage } from '../../shared/asset-storage.js';
import { AppError, bearerSecurity, envelope } from '../../shared/http.js';
import { authenticate, principalOf, requirePermission } from '../auth/auth.routes.js';
import type { AuthService } from '../auth/auth.service.js';
import { importBlueprint } from './engine/blueprint.js';
import { AIEngineRegistry } from './engine/registry.js';
import { EngineError } from './engine/types.js';
import { JobsService } from './jobs.service.js';
import { ProvidersService } from './providers.service.js';
import { WorkflowsService } from './workflows.service.js';

const errors = {
  400: errorEnvelopeSchema,
  401: errorEnvelopeSchema,
  403: errorEnvelopeSchema,
  404: errorEnvelopeSchema,
  409: errorEnvelopeSchema,
  429: errorEnvelopeSchema,
  501: errorEnvelopeSchema,
  503: errorEnvelopeSchema,
};
const api = { tags: ['ai'], security: bearerSecurity };
const byId = { ...api, params: idParamSchema };
const affected = successEnvelope(affectedAssetsSchema);
const workflow = successEnvelope(aiWorkflowDtoSchema);
const job = successEnvelope(aiJobViewSchema);
const output = successEnvelope(aiGenerationOutputDtoSchema);
const provider = successEnvelope(aiProviderAdminDtoSchema);
const model = successEnvelope(aiModelAdminDtoSchema);

async function engineCall<T>(call: () => T | Promise<T>) {
  try {
    return await call();
  } catch (error) {
    if (error instanceof EngineError)
      throw new AppError(
        error.status === 501 ? 501 : 400,
        error.status === 501 ? ErrorCode.AI_FEATURE_NOT_IMPLEMENTED : ErrorCode.AI_WORKFLOW_INVALID,
        error.message,
      );
    throw error;
  }
}

export const aiRoutes: FastifyPluginAsyncZod<{
  db: PrismaClient;
  auth: AuthService;
  store: AssetStorage;
}> = (app, { db, auth, store }) => {
  const registry = new AIEngineRegistry();
  app.addHook('preHandler', authenticate(auth));
  const require = (code: PermissionCode) => requirePermission(code);
  const workflows = (r: FastifyRequest) => new WorkflowsService(db, principalOf(r));
  const providers = (r: FastifyRequest) => new ProvidersService(db, registry, principalOf(r));
  const jobs = (r: FastifyRequest) =>
    new JobsService(db, store, principalOf(r), registry.mockEnabled);
  const readWorkflow = require('ai_workflow:read');
  const editWorkflow = require('ai_workflow:edit');
  const readJob = require('ai_job:read');

  app.get(
    '/node-types',
    {
      preHandler: readWorkflow,
      schema: { ...api, response: { 200: successEnvelope(aiNodeTypesSchema), ...errors } },
    },
    async (r) => envelope(r, await providers(r).catalog()),
  );
  app.get(
    '/workflows',
    {
      preHandler: readWorkflow,
      schema: {
        ...api,
        querystring: aiWorkflowListQuerySchema,
        response: { 200: successEnvelope(pageOf(aiWorkflowDtoSchema)), ...errors },
      },
    },
    async (r) => envelope(r, await workflows(r).list(r.query)),
  );
  app.post(
    '/workflows',
    {
      preHandler: editWorkflow,
      schema: { ...api, body: aiWorkflowInputSchema, response: { 201: workflow, ...errors } },
    },
    async (r, reply) => reply.code(201).send(envelope(r, await workflows(r).create(r.body))),
  );
  app.get(
    '/workflows/:id',
    { preHandler: readWorkflow, schema: { ...byId, response: { 200: workflow, ...errors } } },
    async (r) => envelope(r, await workflows(r).get(r.params.id)),
  );
  app.patch(
    '/workflows/:id',
    {
      preHandler: editWorkflow,
      schema: { ...byId, body: aiWorkflowUpdateSchema, response: { 200: workflow, ...errors } },
    },
    async (r) => envelope(r, await workflows(r).save(r.params.id, r.body)),
  );
  app.delete(
    '/workflows/:id',
    {
      preHandler: require('ai_workflow:delete'),
      schema: { ...byId, response: { 200: affected, ...errors } },
    },
    async (r) => envelope(r, await workflows(r).remove(r.params.id)),
  );
  app.post(
    '/workflows/:id/duplicate',
    { preHandler: editWorkflow, schema: { ...byId, response: { 201: workflow, ...errors } } },
    async (r, reply) =>
      reply.code(201).send(envelope(r, await workflows(r).duplicate(r.params.id))),
  );
  app.get(
    '/workflows/:id/revisions',
    {
      preHandler: readWorkflow,
      schema: {
        ...byId,
        response: { 200: successEnvelope(aiWorkflowRevisionDtoSchema.array()), ...errors },
      },
    },
    async (r) => envelope(r, await workflows(r).revisions(r.params.id)),
  );
  app.post(
    '/workflows/:id/revisions/rollback',
    {
      preHandler: editWorkflow,
      schema: { ...byId, body: aiRollbackSchema, response: { 200: workflow, ...errors } },
    },
    async (r) =>
      envelope(
        r,
        await workflows(r).rollback(r.params.id, r.body.currentVersion, r.body.targetVersion),
      ),
  );
  app.get(
    '/workflows/export/:id',
    {
      preHandler: readWorkflow,
      schema: { ...byId, response: { 200: successEnvelope(jsonObjectSchema), ...errors } },
    },
    async (r) => envelope(r, (await workflows(r).get(r.params.id)).graphJson),
  );
  app.post(
    '/workflows/import',
    {
      bodyLimit: 2 * 1024 * 1024,
      preHandler: editWorkflow,
      schema: { ...api, body: aiWorkflowImportSchema, response: { 201: workflow, ...errors } },
    },
    async (r, reply) => {
      const catalog = await providers(r).catalog();
      const graphJson = await engineCall(() => importBlueprint(r.body.blueprint, catalog));
      const row = await workflows(r).create({
        kind: 'LOCAL_COMFY',
        name: r.body.name,
        graphJson,
        outputKind: 'VIDEO',
        visibility: 'DEPARTMENT',
        tags: [],
      });
      return reply.code(201).send(envelope(r, row));
    },
  );

  app.post(
    '/jobs',
    {
      preHandler: require('ai_job:create'),
      schema: { ...api, body: runAIWorkflowSchema, response: { 202: job, ...errors } },
    },
    async (r, reply) => reply.code(202).send(envelope(r, await jobs(r).submit(r.body))),
  );
  app.get(
    '/jobs',
    {
      preHandler: readJob,
      schema: {
        ...api,
        querystring: aiJobListQuerySchema,
        response: { 200: successEnvelope(pageOf(aiGenerationJobDtoSchema)), ...errors },
      },
    },
    async (r) => envelope(r, await jobs(r).list(r.query)),
  );
  app.get(
    '/jobs/:id',
    { preHandler: readJob, schema: { ...byId, response: { 200: job, ...errors } } },
    async (r) => envelope(r, await jobs(r).detail(r.params.id)),
  );
  app.post(
    '/jobs/:id/cancel',
    {
      preHandler: require('ai_job:cancel'),
      schema: { ...byId, response: { 200: job, ...errors } },
    },
    async (r) => envelope(r, await jobs(r).cancel(r.params.id)),
  );
  app.post(
    '/jobs/:id/retry',
    { preHandler: require('ai_job:retry'), schema: { ...byId, response: { 202: job, ...errors } } },
    async (r, reply) => reply.code(202).send(envelope(r, await jobs(r).retry(r.params.id))),
  );
  app.get(
    '/jobs/:id/outputs',
    {
      preHandler: readJob,
      schema: {
        ...byId,
        response: { 200: successEnvelope(aiGenerationOutputDtoSchema.array()), ...errors },
      },
    },
    async (r) => envelope(r, await jobs(r).outputs(r.params.id)),
  );
  app.post(
    '/outputs/:id/ingest',
    {
      preHandler: require('ai_job:retry'),
      schema: { ...byId, response: { 202: output, ...errors } },
    },
    async (r, reply) => reply.code(202).send(envelope(r, await jobs(r).ingest(r.params.id))),
  );
  app.get(
    '/outputs/:id/provenance',
    {
      preHandler: readJob,
      schema: { ...byId, response: { 200: successEnvelope(visibleProvenanceSchema), ...errors } },
    },
    async (r) => envelope(r, await jobs(r).provenance(r.params.id)),
  );
  app.get(
    '/outputs/:id/preview',
    {
      preHandler: readJob,
      schema: { ...byId, response: { 200: successEnvelope(aiPreviewSchema), ...errors } },
    },
    async (r) => envelope(r, await jobs(r).preview(r.params.id)),
  );
  app.get(
    '/queue',
    {
      preHandler: readJob,
      schema: { ...api, response: { 200: successEnvelope(aiQueueStatusSchema), ...errors } },
    },
    async (r) => envelope(r, await jobs(r).queue()),
  );
  app.get(
    '/queue/stats',
    {
      preHandler: readJob,
      schema: { ...api, response: { 200: successEnvelope(aiQueueStatsSchema), ...errors } },
    },
    async (r) => envelope(r, await jobs(r).stats()),
  );

  app.get(
    '/providers',
    {
      preHandler: require('ai_provider:read'),
      schema: {
        ...api,
        response: { 200: successEnvelope(aiProviderAdminDtoSchema.array()), ...errors },
      },
    },
    async (r) => envelope(r, await providers(r).list()),
  );
  app.post(
    '/providers',
    {
      preHandler: require('ai_provider:write'),
      schema: {
        ...api,
        body: aiProviderRegistrationSchema,
        response: { 201: provider, ...errors },
      },
    },
    async (r, reply) =>
      reply.code(201).send(envelope(r, await engineCall(() => providers(r).create(r.body)))),
  );
  app.patch(
    '/providers/:id',
    {
      preHandler: require('ai_provider:write'),
      schema: { ...byId, body: aiProviderPatchSchema, response: { 200: provider, ...errors } },
    },
    async (r) => envelope(r, await providers(r).patch(r.params.id, r.body)),
  );
  app.delete(
    '/providers/:id',
    {
      preHandler: require('ai_provider:delete'),
      schema: { ...byId, response: { 200: affected, ...errors } },
    },
    async (r) => envelope(r, await providers(r).remove(r.params.id)),
  );
  app.post(
    '/providers/:id/probe',
    {
      preHandler: require('ai_provider:probe'),
      schema: { ...byId, response: { 200: provider, ...errors } },
    },
    async (r) => envelope(r, await providers(r).probe(r.params.id)),
  );
  app.get(
    '/providers/:id/models',
    {
      preHandler: require('ai_provider:read'),
      schema: { ...byId, response: { 200: successEnvelope(aiProviderModelsSchema), ...errors } },
    },
    async (r) => envelope(r, await engineCall(() => providers(r).engineModels(r.params.id))),
  );
  app.post(
    '/providers/:id/models/sync',
    {
      preHandler: require('ai_model:write'),
      schema: { ...byId, response: { 200: affected, ...errors } },
    },
    async (r) => envelope(r, await engineCall(() => providers(r).syncModels(r.params.id))),
  );
  app.get(
    '/models',
    {
      preHandler: require('ai_model:read'),
      schema: {
        ...api,
        response: { 200: successEnvelope(aiModelAdminDtoSchema.array()), ...errors },
      },
    },
    async (r) => envelope(r, await providers(r).models()),
  );
  app.post(
    '/models',
    {
      preHandler: require('ai_model:write'),
      schema: { ...api, body: aiModelInputSchema, response: { 201: model, ...errors } },
    },
    async (r, reply) =>
      reply.code(201).send(envelope(r, await providers(r).saveModel(null, r.body))),
  );
  app.patch(
    '/models/:id',
    {
      preHandler: require('ai_model:write'),
      schema: { ...byId, body: aiModelUpdateSchema, response: { 200: model, ...errors } },
    },
    async (r) => envelope(r, await providers(r).saveModel(r.params.id, r.body)),
  );
  app.delete(
    '/models/:id',
    {
      preHandler: require('ai_model:delete'),
      schema: { ...byId, response: { 200: affected, ...errors } },
    },
    async (r) => envelope(r, await providers(r).removeModel(r.params.id)),
  );
  return Promise.resolve();
};
