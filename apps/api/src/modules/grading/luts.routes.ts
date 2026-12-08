import type { PrismaClient } from '@prisma/client';
import {
  PermissionCode,
  errorEnvelopeSchema,
  lutListDtoSchema,
  lutQuerySchema,
  successEnvelope,
} from '@video/contracts';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';

import { bearerSecurity, envelope } from '../../shared/http.js';
import { authenticate, principalOf, requirePermission } from '../auth/auth.routes.js';
import type { AuthService } from '../auth/auth.service.js';
import { listLuts } from './luts.js';

export const lutRoutes: FastifyPluginAsyncZod<{ db: PrismaClient; auth: AuthService }> = (
  app,
  { db, auth },
) => {
  app.get(
    '/luts',
    {
      preHandler: [authenticate(auth), requirePermission(PermissionCode['grade:write'])],
      schema: {
        tags: ['editor'],
        security: bearerSecurity,
        summary: '查找可见的三维 LUT',
        querystring: lutQuerySchema,
        response: {
          200: successEnvelope(lutListDtoSchema),
          400: errorEnvelopeSchema,
          401: errorEnvelopeSchema,
          403: errorEnvelopeSchema,
        },
      },
    },
    async (request) =>
      envelope(request, await listLuts(db, principalOf(request), request.query.keyword)),
  );
  return Promise.resolve();
};
