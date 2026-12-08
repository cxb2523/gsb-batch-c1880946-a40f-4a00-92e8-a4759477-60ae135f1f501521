import type { PrismaClient } from '@prisma/client';
import {
  editorVersionParamSchema,
  errorEnvelopeSchema,
  platformAccountDtoSchema,
  platformAccountInputSchema,
  platformAccountPageSchema,
  platformAccountQuerySchema,
  platformAccountUpdateSchema,
  platformAuthorizationDtoSchema,
  platformPresetDtoSchema,
  publishMockVideoSchema,
  publishPlanInputSchema,
  publishSourcesSchema,
  publishTaskDtoSchema,
  publishTaskListQuerySchema,
  publishTaskPageSchema,
  successEnvelope,
} from '@video/contracts';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';

import type { AssetStorage } from '../../shared/asset-storage.js';
import { bearerSecurity, envelope } from '../../shared/http.js';
import { authenticate, principalOf, requirePermission } from '../auth/auth.routes.js';
import type { AuthService } from '../auth/auth.service.js';
import { PlatformRegistry } from './platforms/registry.js';
import { PlatformsService } from './platforms.service.js';
import { PublishService } from './publish.service.js';

const schema = { tags: ['publishing'], security: bearerSecurity };
const byId = { ...schema, params: editorVersionParamSchema };
const errors = {
  400: errorEnvelopeSchema,
  401: errorEnvelopeSchema,
  403: errorEnvelopeSchema,
  404: errorEnvelopeSchema,
  409: errorEnvelopeSchema,
  501: errorEnvelopeSchema,
};
const read = requirePermission('publish:read');
const create = requirePermission('publish:create');
const readAccount = requirePermission('platform_account:read');
const writeAccount = requirePermission('platform_account:write');
const authorize = requirePermission('platform_account:authorize');

export const publishingRoutes: FastifyPluginAsyncZod<{
  db: PrismaClient;
  store: AssetStorage;
  auth: AuthService;
}> = (app, { db, store, auth }) => {
  const registry = new PlatformRegistry();
  const accounts = (r: FastifyRequest) => new PlatformsService(db, principalOf(r), registry);
  const publish = (r: FastifyRequest) => new PublishService(db, store, principalOf(r), registry);
  app.addHook('preHandler', authenticate(auth));
  app.get(
    '/platforms',
    {
      preHandler: readAccount,
      schema: {
        ...schema,
        response: { 200: successEnvelope(platformPresetDtoSchema.array()), ...errors },
      },
    },
    async (r) => envelope(r, await accounts(r).presets()),
  );
  app.get(
    '/platform-accounts',
    {
      preHandler: readAccount,
      schema: {
        ...schema,
        querystring: platformAccountQuerySchema,
        response: { 200: successEnvelope(platformAccountPageSchema), ...errors },
      },
    },
    async (r) => envelope(r, await accounts(r).list(r.query)),
  );
  app.post(
    '/platform-accounts',
    {
      preHandler: writeAccount,
      schema: {
        ...schema,
        body: platformAccountInputSchema,
        response: { 201: successEnvelope(platformAccountDtoSchema), ...errors },
      },
    },
    async (r, reply) => reply.code(201).send(envelope(r, await accounts(r).create(r.body))),
  );
  app.patch(
    '/platform-accounts/:id',
    {
      preHandler: writeAccount,
      schema: {
        ...byId,
        body: platformAccountUpdateSchema,
        response: { 200: successEnvelope(platformAccountDtoSchema), ...errors },
      },
    },
    async (r) => envelope(r, await accounts(r).update(r.params.id, r.body)),
  );
  app.post(
    '/platform-accounts/:id/mock-authorize',
    {
      preHandler: authorize,
      schema: { ...byId, response: { 200: successEnvelope(platformAccountDtoSchema), ...errors } },
    },
    async (r) => envelope(r, await accounts(r).authorize(r.params.id)),
  );
  app.post(
    '/platform-accounts/:id/authorize',
    {
      preHandler: authorize,
      schema: {
        ...byId,
        response: { 200: successEnvelope(platformAuthorizationDtoSchema), ...errors },
      },
    },
    (r) => accounts(r).realAuthorization(r.params.id),
  );

  app.get(
    '/versions/:id/publish-sources',
    {
      preHandler: create,
      schema: { ...byId, response: { 200: successEnvelope(publishSourcesSchema), ...errors } },
    },
    async (r) => envelope(r, await publish(r).sources(r.params.id)),
  );
  app.post(
    '/versions/:id/publish-plan',
    {
      preHandler: create,
      schema: {
        ...byId,
        body: publishPlanInputSchema,
        response: { 202: successEnvelope(publishTaskDtoSchema.array()), ...errors },
      },
    },
    async (r, reply) =>
      reply.code(202).send(envelope(r, await publish(r).submit(r.params.id, r.body))),
  );
  app.get(
    '/publish-tasks',
    {
      preHandler: read,
      schema: {
        ...schema,
        querystring: publishTaskListQuerySchema,
        response: { 200: successEnvelope(publishTaskPageSchema), ...errors },
      },
    },
    async (r) => envelope(r, await publish(r).list(r.query)),
  );
  app.get(
    '/publish-tasks/:id',
    {
      preHandler: read,
      schema: { ...byId, response: { 200: successEnvelope(publishTaskDtoSchema), ...errors } },
    },
    async (r) => envelope(r, await publish(r).get(r.params.id)),
  );
  app.get(
    '/publish-tasks/:id/mock-video',
    {
      preHandler: read,
      schema: { ...byId, response: { 200: successEnvelope(publishMockVideoSchema), ...errors } },
    },
    async (r) => envelope(r, await publish(r).mockVideo(r.params.id)),
  );
  app.post(
    '/publish-tasks/:id/retry',
    {
      preHandler: requirePermission('publish:retry'),
      schema: { ...byId, response: { 200: successEnvelope(publishTaskDtoSchema), ...errors } },
    },
    async (r) => envelope(r, await publish(r).retry(r.params.id)),
  );
  app.post(
    '/publish-tasks/:id/cancel',
    {
      preHandler: requirePermission('publish:cancel'),
      schema: { ...byId, response: { 200: successEnvelope(publishTaskDtoSchema), ...errors } },
    },
    async (r) => envelope(r, await publish(r).cancel(r.params.id)),
  );
  return Promise.resolve();
};
