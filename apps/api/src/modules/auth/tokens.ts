import { randomUUID } from 'node:crypto';

import { ErrorCode, idSchema } from '@video/contracts';
import { SignJWT, errors, jwtVerify } from 'jose';
import { z } from 'zod';

import { AppError } from '../../shared/http.js';

const issuer = 'videosystem';
const accessTtl = 15 * 60;
export const reviewTtl = 5 * 60;
export const refreshTtl = 7 * 24 * 60 * 60;
const claimsSchema = z.object({
  sub: idSchema,
  sid: idSchema,
  jti: idSchema,
  departmentId: idSchema,
  type: z.enum(['access', 'refresh']),
  roles: z.array(z.string()),
});
type Claims = z.infer<typeof claimsSchema>;
type TokenIdentity = Pick<Claims, 'departmentId' | 'roles'> & { id: string };

export class Tokens {
  private readonly keys: Record<Claims['type'], Uint8Array>;

  constructor(accessSecret: string, refreshSecret: string) {
    const encoder = new TextEncoder();
    this.keys = { access: encoder.encode(accessSecret), refresh: encoder.encode(refreshSecret) };
  }

  issue(user: TokenIdentity, sid: string, refreshId: string, expiresAt: Date) {
    const now = Math.floor(Date.now() / 1000);
    const sign = (type: Claims['type'], jwtId: string, expiration: number) =>
      new SignJWT({
        sid,
        type,
        departmentId: user.departmentId,
        roles: user.roles,
      })
        .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
        .setIssuer(issuer)
        .setAudience(type)
        .setSubject(user.id)
        .setJti(jwtId)
        .setIssuedAt(now)
        .setExpirationTime(expiration)
        .sign(this.keys[type]);
    return Promise.all([
      sign(
        'access',
        randomUUID(),
        Math.min(now + accessTtl, Math.floor(expiresAt.getTime() / 1000)),
      ),
      sign('refresh', refreshId, Math.floor(expiresAt.getTime() / 1000)),
    ]);
  }

  async verify(token: string, type: Claims['type']) {
    try {
      const { payload } = await jwtVerify(token, this.keys[type], {
        algorithms: ['HS256'],
        issuer,
        audience: type,
        typ: 'JWT',
        requiredClaims: ['exp', 'iat'],
      });
      const parsed = claimsSchema.safeParse(payload);
      if (parsed.success && parsed.data.type === type) return parsed.data;
    } catch (error) {
      if (type === 'access' && error instanceof errors.JWTExpired) {
        throw new AppError(401, ErrorCode.TOKEN_EXPIRED, '登录已过期');
      }
    }
    throw new AppError(401, ErrorCode.TOKEN_INVALID, '登录状态无效');
  }

  reviewTicket(claims: Pick<Claims, 'sub' | 'sid'>, versionId: string) {
    return new SignJWT({ sid: claims.sid, versionId })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setIssuer(issuer)
      .setAudience('review-manifest')
      .setSubject(claims.sub)
      .setIssuedAt()
      .setExpirationTime(`${reviewTtl}s`)
      .sign(this.keys.access);
  }

  async verifyReviewTicket(token: string, versionId: string) {
    try {
      const { payload } = await jwtVerify(token, this.keys.access, {
        algorithms: ['HS256'],
        issuer,
        audience: 'review-manifest',
        typ: 'JWT',
        requiredClaims: ['exp', 'iat'],
      });
      return z
        .object({ sid: idSchema, sub: idSchema, versionId: z.literal(versionId) })
        .parse(payload);
    } catch {
      throw new AppError(401, ErrorCode.TOKEN_INVALID, '播放凭据已失效');
    }
  }
}
