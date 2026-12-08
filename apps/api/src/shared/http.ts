import { ErrorCode, type errorEnvelopeSchema } from '@video/contracts';
import type { FastifyRequest } from 'fastify';
import type { z } from 'zod';

export class AppError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export function envelope<T>(request: FastifyRequest, data: T) {
  return { success: true as const, data, meta: { requestId: request.id } };
}

export function failure(
  request: FastifyRequest,
  code: ErrorCode,
  message: string,
  details?: z.infer<typeof errorEnvelopeSchema>['error']['details'],
) {
  return { success: false as const, error: { code, message, requestId: request.id, details } };
}

export function requestAudit(request: FastifyRequest) {
  return {
    ip: request.ip.slice(0, 64),
    userAgent: request.headers['user-agent']?.slice(0, 2048),
    requestId: request.id,
  };
}

export const bearerSecurity = [{ bearerAuth: [] }];

export const unauthenticated = () => new AppError(401, ErrorCode.UNAUTHORIZED, '请先登录');
export const forbidden = () => new AppError(403, ErrorCode.FORBIDDEN, '没有权限执行此操作');
export const notFound = () => new AppError(404, ErrorCode.NOT_FOUND, '记录不存在');
