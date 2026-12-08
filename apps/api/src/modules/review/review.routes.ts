import type { PrismaClient } from '@prisma/client';
import {
  type PermissionCode,
  advanceStageInputSchema,
  aiLicenseWarningsSchema,
  approvalInstanceDtoSchema,
  approvalRolesSchema,
  approvalTemplateDtoSchema,
  approvalTemplateInputSchema,
  approveNodeSchema,
  createCommentSchema,
  editorRenderResultSchema,
  errorEnvelopeSchema,
  idParamSchema,
  productionStageSchema,
  rejectNodeSchema,
  resolveCommentSchema,
  reviewCommentDtoSchema,
  reviewCommentsQuerySchema,
  reviewPlaybackSchema,
  stageChecksDtoSchema,
  stageChecksQuerySchema,
  submitApprovalSchema,
  successEnvelope,
} from '@video/contracts';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import type { AssetStorage } from '../../shared/asset-storage.js';
import { bearerSecurity, envelope, forbidden, requestAudit } from '../../shared/http.js';
import { authenticate, principalOf, requirePermission } from '../auth/auth.routes.js';
import type { AuthService } from '../auth/auth.service.js';
import { reviewTtl } from '../auth/tokens.js';
import { EditorRenderService } from '../versions/editor-render.service.js';
import { ApprovalTemplates } from './approval-templates.js';
import { ApprovalService } from './approval.service.js';
import { CommentsService } from './comments.service.js';
import { ReviewPlayback, reviewPlaylistPath } from './review-playback.js';
import { StagesService } from './stages.service.js';

const errors = {
  400: errorEnvelopeSchema,
  401: errorEnvelopeSchema,
  403: errorEnvelopeSchema,
  404: errorEnvelopeSchema,
  409: errorEnvelopeSchema,
};
const api = { tags: ['review'], security: bearerSecurity };
const byId = { ...api, params: idParamSchema };
const ticketCookie = 'video_review';

function allowed(request: FastifyRequest, ...permissions: PermissionCode[]) {
  const actor = principalOf(request);
  if (!permissions.some((permission) => actor.user.permissions.includes(permission)))
    throw forbidden();
  return actor;
}

export const reviewRoutes: FastifyPluginAsyncZod<{
  db: PrismaClient;
  store: AssetStorage;
  auth: AuthService;
}> = (app, { db, store, auth }) => {
  const login = authenticate(auth);
  const stages = (request: FastifyRequest) => new StagesService(db, store, principalOf(request));
  const comments = (request: FastifyRequest) =>
    new CommentsService(db, store, principalOf(request));
  const templates = (request: FastifyRequest) => new ApprovalTemplates(db, principalOf(request));
  const approval = (request: FastifyRequest) =>
    new ApprovalService(db, store, principalOf(request));
  const require = (code: PermissionCode) => [login, requirePermission(code)];
  const instance = successEnvelope(approvalInstanceDtoSchema);
  const history = successEnvelope(approvalInstanceDtoSchema.array());
  app.get(
    '/versions/:id/stage-checks',
    {
      preHandler: require('stage:advance'),
      schema: {
        ...byId,
        querystring: stageChecksQuerySchema,
        response: { 200: successEnvelope(stageChecksDtoSchema), ...errors },
      },
    },
    async (request) =>
      envelope(
        request,
        await stages(request).checks(request.params.id, request.query.ungraded === 'true'),
      ),
  );
  app.post(
    '/versions/:id/advance-stage',
    {
      preHandler: require('stage:advance'),
      schema: {
        ...byId,
        body: advanceStageInputSchema,
        response: {
          200: successEnvelope(z.object({ productionStage: productionStageSchema })),
          ...errors,
        },
      },
    },
    async (request) =>
      envelope(
        request,
        await stages(request).advance(
          request.params.id,
          request.body.toStage,
          request.body.useUngradedPreview === true,
          requestAudit(request),
        ),
      ),
  );
  app.post(
    '/versions/:id/review-preview',
    {
      preHandler: require('stage:advance'),
      schema: { ...byId, response: { 202: successEnvelope(editorRenderResultSchema), ...errors } },
    },
    async (request, reply) => {
      const renders = new EditorRenderService(db, store, principalOf(request));
      return reply
        .code(202)
        .send(envelope(request, await renders.submit(request.params.id, 'reference')));
    },
  );
  app.get(
    '/versions/:id/review/playback',
    {
      preHandler: login,
      schema: { ...byId, response: { 200: successEnvelope(reviewPlaybackSchema), ...errors } },
    },
    async (request, reply) => {
      const id = request.params.id;
      const actor = allowed(request, 'comment:read', 'approval:read', 'stage:advance');
      const playback = await new ReviewPlayback(db, store, actor).playback(id);
      void reply.header('Cache-Control', 'no-store');
      if (playback.hlsPath) {
        void reply.setCookie(
          ticketCookie,
          await auth.issueReviewTicket(request.headers.authorization, id),
          {
            httpOnly: true,
            secure: request.protocol === 'https',
            sameSite: 'strict',
            path: reviewPlaylistPath(id),
            maxAge: reviewTtl,
          },
        );
      }
      return envelope(request, playback);
    },
  );
  app.get(
    '/versions/:id/review/ai-license',
    {
      preHandler: login,
      schema: { ...byId, response: { 200: successEnvelope(aiLicenseWarningsSchema), ...errors } },
    },
    async (request) => {
      const actor = allowed(request, 'comment:read', 'approval:read');
      return envelope(
        request,
        await new ReviewPlayback(db, store, actor).aiLicenseWarnings(request.params.id),
      );
    },
  );
  app.get(
    '/versions/:id/review/index.m3u8',
    {
      schema: { params: idParamSchema, tags: ['review'], response: { 200: z.string(), ...errors } },
    },
    async (request, reply) => {
      const id = request.params.id;
      request.principal = await auth.reviewPrincipal(request.cookies[ticketCookie], id);
      const actor = allowed(request, 'comment:read', 'approval:read', 'stage:advance');
      const playlist = await new ReviewPlayback(db, store, actor).manifest(id);
      return reply
        .header('Cache-Control', 'private, no-store')
        .type('application/vnd.apple.mpegurl')
        .send(playlist);
    },
  );
  app.get(
    '/versions/:id/comments',
    {
      preHandler: require('comment:read'),
      schema: {
        ...byId,
        querystring: reviewCommentsQuerySchema,
        response: { 200: successEnvelope(reviewCommentDtoSchema.array()), ...errors },
      },
    },
    async (request) =>
      envelope(request, await comments(request).list(request.params.id, request.query.status)),
  );
  app.post(
    '/versions/:id/comments',
    {
      preHandler: require('comment:create'),
      schema: {
        ...byId,
        body: createCommentSchema,
        response: { 201: successEnvelope(reviewCommentDtoSchema), ...errors },
      },
    },
    async (request, reply) =>
      reply
        .code(201)
        .send(
          envelope(
            request,
            await comments(request).create(request.params.id, request.body, requestAudit(request)),
          ),
        ),
  );
  app.post(
    '/comments/:id/resolve',
    {
      preHandler: login,
      schema: {
        ...byId,
        body: resolveCommentSchema,
        response: { 200: successEnvelope(reviewCommentDtoSchema), ...errors },
      },
    },
    async (request) => {
      allowed(request, 'comment:resolve', 'comment:reply');
      return envelope(
        request,
        await comments(request).resolve(request.params.id, request.body, requestAudit(request)),
      );
    },
  );
  app.get(
    '/approval-templates',
    {
      preHandler: login,
      schema: {
        ...api,
        response: { 200: successEnvelope(approvalTemplateDtoSchema.array()), ...errors },
      },
    },
    async (request) => {
      allowed(request, 'approval:submit', 'approval:template_write');
      return envelope(request, await templates(request).list());
    },
  );
  app.get(
    '/approval-templates/roles',
    {
      preHandler: require('approval:template_write'),
      schema: { ...api, response: { 200: successEnvelope(approvalRolesSchema), ...errors } },
    },
    async (request) => envelope(request, await templates(request).roles()),
  );
  app.post(
    '/approval-templates',
    {
      preHandler: require('approval:template_write'),
      schema: {
        ...api,
        body: approvalTemplateInputSchema,
        response: { 201: successEnvelope(approvalTemplateDtoSchema), ...errors },
      },
    },
    async (request, reply) =>
      reply
        .code(201)
        .send(
          envelope(
            request,
            await templates(request).save(null, request.body, requestAudit(request)),
          ),
        ),
  );
  app.put(
    '/approval-templates/:id',
    {
      preHandler: require('approval:template_write'),
      schema: {
        ...byId,
        body: approvalTemplateInputSchema,
        response: { 200: successEnvelope(approvalTemplateDtoSchema), ...errors },
      },
    },
    async (request) =>
      envelope(
        request,
        await templates(request).save(request.params.id, request.body, requestAudit(request)),
      ),
  );
  app.post(
    '/versions/:id/submit-approval',
    {
      preHandler: require('approval:submit'),
      schema: { ...byId, body: submitApprovalSchema, response: { 201: instance, ...errors } },
    },
    async (request, reply) =>
      reply
        .code(201)
        .send(
          envelope(
            request,
            await approval(request).submit(
              request.params.id,
              request.body.templateId,
              requestAudit(request),
            ),
          ),
        ),
  );
  app.get(
    '/versions/:id/approvals',
    {
      preHandler: require('approval:read'),
      schema: { ...byId, response: { 200: history, ...errors } },
    },
    async (request) => envelope(request, await approval(request).history(request.params.id)),
  );
  app.get(
    '/approval-instances/:id',
    {
      preHandler: require('approval:read'),
      schema: { ...byId, response: { 200: instance, ...errors } },
    },
    async (request) => envelope(request, await approval(request).get(request.params.id)),
  );
  app.get(
    '/approval-tasks',
    {
      preHandler: require('approval:read'),
      schema: { ...api, response: { 200: history, ...errors } },
    },
    async (request) => envelope(request, await approval(request).tasks()),
  );
  app.post(
    '/approval-nodes/:id/approve',
    {
      preHandler: require('approval:approve'),
      schema: { ...byId, body: approveNodeSchema, response: { 200: instance, ...errors } },
    },
    async (request) =>
      envelope(
        request,
        await approval(request).act(
          request.params.id,
          request.body.comment || null,
          null,
          requestAudit(request),
        ),
      ),
  );
  app.post(
    '/approval-nodes/:id/reject',
    {
      preHandler: require('approval:return'),
      schema: { ...byId, body: rejectNodeSchema, response: { 200: instance, ...errors } },
    },
    async (request) =>
      envelope(
        request,
        await approval(request).act(
          request.params.id,
          request.body.comment,
          request.body.returnToStage,
          requestAudit(request),
        ),
      ),
  );
  return Promise.resolve();
};
