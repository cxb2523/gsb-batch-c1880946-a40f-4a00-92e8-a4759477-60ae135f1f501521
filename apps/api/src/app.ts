import cookie from '@fastify/cookie';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { Prisma, PrismaClient } from '@prisma/client';
import {
  ErrorCode,
  type HealthResponse,
  errorEnvelopeSchema,
  healthResponseSchema,
} from '@video/contracts';
import Fastify from 'fastify';
import {
  type ZodTypeProvider,
  hasZodFastifySchemaValidationErrors,
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
} from 'fastify-type-provider-zod';

import type { readEnv } from './config/env.js';
import { adminRoutes } from './modules/admin/admin.routes.js';
import { assetRoutes } from './modules/assets/assets.routes.js';
import { aiRoutes } from './modules/ai/ai.routes.js';
import { authRoutes } from './modules/auth/auth.routes.js';
import { AuthService } from './modules/auth/auth.service.js';
import { Tokens } from './modules/auth/tokens.js';
import { projectRoutes } from './modules/projects/projects.routes.js';
import { publishingRoutes } from './modules/publish/publish.routes.js';
import { versionRoutes } from './modules/versions/versions.routes.js';
import { lutRoutes } from './modules/grading/luts.routes.js';
import { masterRoutes } from './modules/masters/masters.routes.js';
import { reviewRoutes } from './modules/review/review.routes.js';
import { AppError, failure } from './shared/http.js';
import { AssetStorage } from './shared/asset-storage.js';
import type { StorageConfig } from './shared/storage.js';

type AppConfig = Pick<
  ReturnType<typeof readEnv>,
  | 'LOG_LEVEL'
  | 'DATABASE_URL'
  | 'JWT_SECRET'
  | 'JWT_REFRESH_SECRET'
  | 'CORS_ORIGIN'
  | 'TRUST_PROXY_HOPS'
> &
  StorageConfig;

export async function createApp(
  config: AppConfig,
  db = new PrismaClient({ datasourceUrl: config.DATABASE_URL }),
) {
  const store = new AssetStorage(config);
  const app = Fastify({
    trustProxy: config.TRUST_PROXY_HOPS === 1 ? (_address, hop) => hop === 0 : false,
    requestIdHeader: false,
    logger: {
      level: config.LOG_LEVEL,
      redact: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]'],
    },
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.decorateRequest('principal', null);
  app.addHook('onClose', async () => {
    store.close();
    await db.$disconnect();
  });
  await app.register(cookie);

  app.addHook('onRequest', (request, reply, done) => {
    reply.header('X-Request-Id', request.id);
    done();
  });

  app.setNotFoundHandler((request, reply) =>
    reply.code(404).send({
      success: false,
      error: { code: ErrorCode.NOT_FOUND, message: '接口不存在', requestId: request.id },
    }),
  );

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof AppError) {
      return reply.code(error.statusCode).send(failure(request, error.code, error.message));
    }
    if (hasZodFastifySchemaValidationErrors(error)) {
      const details = error.validation.map(({ instancePath, message }) => ({
        field: instancePath.split('/').slice(1).join('.') || undefined,
        message: message ?? '参数不正确',
      }));
      return reply
        .code(400)
        .send(failure(request, ErrorCode.VALIDATION_FAILED, '请检查输入参数', details));
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') {
      return reply.code(409).send(failure(request, ErrorCode.CONFLICT, '数据已变化，请重试'));
    }
    if (error instanceof SyntaxError && 'statusCode' in error && error.statusCode === 400) {
      return reply.code(400).send(failure(request, ErrorCode.VALIDATION_FAILED, '请求格式有误'));
    }
    request.log.error(
      { errorType: error instanceof Error ? error.name : 'Unknown' },
      'Request failed',
    );
    return reply.code(500).send({
      success: false,
      error: {
        code: ErrorCode.INTERNAL_ERROR,
        message: '服务暂不可用，请稍后再试',
        requestId: request.id,
      },
    });
  });

  await app.register(swagger, {
    openapi: {
      openapi: '3.1.0',
      info: { title: '视频制作全流程管理系统 API', version: '0.0.0' },
      components: {
        securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
      },
    },
    transform: jsonSchemaTransform,
  });
  await app.register(swaggerUi, { routePrefix: '/docs' });

  app.get(
    '/api/v1/health',
    {
      schema: {
        tags: ['system'],
        summary: 'API 存活检查',
        response: { 200: healthResponseSchema, 500: errorEnvelopeSchema },
      },
    },
    (request): HealthResponse => ({
      success: true,
      data: { status: 'ok' },
      meta: { requestId: request.id },
    }),
  );

  const auth = new AuthService(db, new Tokens(config.JWT_SECRET, config.JWT_REFRESH_SECRET));
  await app.register(authRoutes, {
    prefix: '/api/v1/auth',
    auth,
    origin: new URL(config.CORS_ORIGIN).origin,
  });
  await app.register(adminRoutes, { prefix: '/api/v1/admin', auth, db });
  await app.register(assetRoutes, { prefix: '/api/v1/assets', auth, db, store });
  await app.register(projectRoutes, { prefix: '/api/v1/projects', auth, db, store });
  await app.register(versionRoutes, { prefix: '/api/v1/versions', auth, db, store });
  await app.register(lutRoutes, { prefix: '/api/v1', auth, db });
  await app.register(reviewRoutes, { prefix: '/api/v1', auth, db, store });
  await app.register(masterRoutes, { prefix: '/api/v1', auth, db, store });
  await app.register(publishingRoutes, { prefix: '/api/v1', auth, db, store });
  await app.register(aiRoutes, { prefix: '/api/v1/ai', auth, db, store });
  return app;
}
