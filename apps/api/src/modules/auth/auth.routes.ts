import {
  type PermissionCode,
  currentUserSchema,
  errorEnvelopeSchema,
  loginInputSchema,
  sessionDtoSchema,
  signedOutSchema,
  successEnvelope,
} from '@video/contracts';
import type { FastifyReply, FastifyRequest, preHandlerHookHandler } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';

import {
  bearerSecurity,
  envelope,
  forbidden,
  requestAudit,
  unauthenticated,
} from '../../shared/http.js';
import type { AuthService } from './auth.service.js';

const refreshCookie = 'video_refresh';
const cookiePath = '/api/v1/auth';
const authResponses = {
  400: errorEnvelopeSchema,
  401: errorEnvelopeSchema,
  403: errorEnvelopeSchema,
  429: errorEnvelopeSchema,
};

export function principalOf(request: FastifyRequest) {
  if (!request.principal) throw unauthenticated();
  return request.principal;
}
export function requirePermission(code: PermissionCode): preHandlerHookHandler {
  return (request, _reply, done) => {
    if (!principalOf(request).user.permissions.includes(code)) throw forbidden();
    done();
  };
}
export function authenticate(auth: AuthService) {
  return async (request: FastifyRequest) => {
    request.principal = await auth.authenticate(request.headers.authorization);
  };
}

function cookieOptions(request: FastifyRequest) {
  return {
    httpOnly: true,
    sameSite: 'strict' as const,
    secure: request.protocol === 'https',
    path: cookiePath,
  };
}
function sendSession(
  request: FastifyRequest,
  reply: FastifyReply,
  session: Awaited<ReturnType<AuthService['login']>>,
) {
  reply.setCookie(refreshCookie, session.refreshToken, {
    ...cookieOptions(request),
    expires: session.expiresAt,
  });
  return envelope(request, session.data);
}

export const authRoutes: FastifyPluginAsyncZod<{ auth: AuthService; origin: string }> = (
  app,
  { auth, origin },
) => {
  app.addHook('onRequest', (request, reply, done) => {
    reply.header('Cache-Control', 'no-store');
    const source = request.headers.origin;
    if (
      request.method === 'POST' &&
      source &&
      source !== origin &&
      source !== `${request.protocol}://${request.host}`
    ) {
      done(forbidden());
      return;
    }
    done();
  });

  app.post(
    '/login',
    {
      schema: {
        tags: ['auth'],
        summary: '登录',
        body: loginInputSchema,
        response: { 200: successEnvelope(sessionDtoSchema), ...authResponses },
      },
    },
    async (request, reply) =>
      sendSession(request, reply, await auth.login(request.body, requestAudit(request))),
  );

  app.post(
    '/refresh',
    {
      schema: {
        tags: ['auth'],
        summary: '轮换刷新会话 Cookie',
        response: { 200: successEnvelope(sessionDtoSchema), ...authResponses },
      },
    },
    async (request, reply) =>
      sendSession(request, reply, await auth.refresh(request.cookies[refreshCookie])),
  );

  app.post(
    '/logout',
    {
      schema: {
        tags: ['auth'],
        summary: '退出登录',
        response: { 200: successEnvelope(signedOutSchema), ...authResponses },
      },
    },
    async (request, reply) => {
      await auth.logout(request.cookies[refreshCookie], requestAudit(request));
      reply.clearCookie(refreshCookie, cookieOptions(request));
      return envelope(request, { signedOut: true as const });
    },
  );

  app.get(
    '/me',
    {
      preHandler: authenticate(auth),
      schema: {
        tags: ['auth'],
        summary: '读取当前用户',
        security: bearerSecurity,
        response: { 200: successEnvelope(currentUserSchema), ...authResponses },
      },
    },
    (request) => envelope(request, principalOf(request).user),
  );
  return Promise.resolve();
};
