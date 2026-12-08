import { randomUUID } from 'node:crypto';

import type { Prisma, PrismaClient } from '@prisma/client';
import { ErrorCode, type LoginInput } from '@video/contracts';
import { argon2id, hash, verify } from 'argon2';

import { AppError, type requestAudit, unauthenticated } from '../../shared/http.js';
import { companyRoles } from '../../shared/visibility.js';
import { type Principal, currentUser, userSelect } from './identity.js';
import { LoginLimits } from './limits.js';
import { Tokens, refreshTtl } from './tokens.js';

type Audit = ReturnType<typeof requestAudit>;
const activeUser = {
  deletedAt: null,
  status: 'ACTIVE',
  department: { deletedAt: null, enabled: true },
} satisfies Prisma.UserWhereInput;

export class AuthService {
  private readonly limits = new LoginLimits();
  private readonly dummyHash = hash(randomUUID(), {
    type: argon2id,
    memoryCost: 19456,
    timeCost: 2,
    parallelism: 1,
  });

  constructor(
    private readonly db: PrismaClient,
    private readonly tokens: Tokens,
  ) {}

  private failure(message = '用户名或密码错误') {
    return new AppError(401, ErrorCode.UNAUTHORIZED, message);
  }

  async login(input: LoginInput, audit: Audit) {
    const now = Date.now();
    let actorId: string | undefined;
    try {
      this.limits.checkIp(audit.ip, now);
      this.limits.checkAccount(input.username, now);
      const user = await this.db.user.findFirst({
        where: { username: input.username, deletedAt: null },
        select: {
          ...userSelect,
          passwordHash: true,
          department: { select: { deletedAt: true, enabled: true } },
        },
      });
      actorId = user?.id;
      const hashToVerify = user?.passwordHash ?? (await this.dummyHash);
      const valid = await verify(hashToVerify, input.password);
      this.limits.checkAccount(input.username, Date.now());
      if (!user || !valid) {
        this.limits.failure(input.username, Date.now());
        throw this.failure();
      }
      if (user.status === 'LOCKED')
        throw new AppError(429, ErrorCode.ACCOUNT_LOCKED, '账号已锁定，请联系管理员');
      if (user.status !== 'ACTIVE' || user.department.deletedAt || !user.department.enabled) {
        throw new AppError(403, ErrorCode.FORBIDDEN, '账号已停用，请联系管理员');
      }
      this.limits.success(input.username);
      const sid = randomUUID();
      const refreshId = randomUUID();
      const expiresAt = new Date(Date.now() + refreshTtl * 1000);
      const loggedIn = await this.db.$transaction(async (tx) => {
        await tx.authSession.deleteMany({
          where: { userId: user.id, expiresAt: { lte: new Date() } },
        });
        await tx.authSession.create({ data: { id: sid, userId: user.id, refreshId, expiresAt } });
        const updated = await tx.user.update({
          where: { id: user.id, ...activeUser },
          data: { lastLoginAt: new Date() },
          select: userSelect,
        });
        await tx.auditLog.create({
          data: {
            ...audit,
            actorId,
            action: 'LOGIN_SUCCESS',
            targetType: 'User',
            targetId: user.id,
          },
        });
        return currentUser(updated);
      });
      return this.issue(loggedIn, sid, refreshId, expiresAt);
    } catch (error) {
      if (error instanceof AppError) {
        await this.db.auditLog.create({
          data: {
            ...audit,
            actorId,
            action: 'LOGIN_FAILURE',
            targetType: 'User',
            targetId: actorId,
            after: { code: error.code },
          },
        });
      }
      throw error;
    }
  }

  async refresh(token: string | undefined) {
    if (!token) throw unauthenticated();
    const claims = await this.tokens.verify(token, 'refresh');
    const refreshId = randomUUID();
    const now = new Date();
    return this.db.$transaction(async (tx) => {
      const where = {
        id: claims.sid,
        userId: claims.sub,
        expiresAt: { gt: now },
        user: activeUser,
      };
      const rotated = await tx.authSession.updateMany({
        where: { ...where, refreshId: claims.jti },
        data: { refreshId },
      });
      if (rotated.count !== 1) throw new AppError(401, ErrorCode.TOKEN_INVALID, '登录状态无效');
      const session = await tx.authSession.findFirstOrThrow({
        where,
        select: { expiresAt: true, user: { select: userSelect } },
      });
      return this.issue(currentUser(session.user), claims.sid, refreshId, session.expiresAt);
    });
  }

  async logout(token: string | undefined, audit: Audit) {
    if (!token) return;
    let claims;
    try {
      claims = await this.tokens.verify(token, 'refresh');
    } catch (error) {
      if (error instanceof AppError) return;
      throw error;
    }
    await this.db.$transaction(async (tx) => {
      const removed = await tx.authSession.deleteMany({
        where: { id: claims.sid, userId: claims.sub },
      });
      if (removed.count)
        await tx.auditLog.create({
          data: {
            ...audit,
            actorId: claims.sub,
            action: 'LOGOUT',
            targetType: 'User',
            targetId: claims.sub,
          },
        });
    });
  }

  async authenticate(header: string | undefined): Promise<Principal> {
    if (!header?.startsWith('Bearer ')) throw unauthenticated();
    const claims = await this.tokens.verify(header.slice(7), 'access');
    return this.sessionPrincipal(claims);
  }

  async issueReviewTicket(header: string | undefined, versionId: string) {
    if (!header?.startsWith('Bearer ')) throw unauthenticated();
    const claims = await this.tokens.verify(header.slice(7), 'access');
    return this.tokens.reviewTicket(claims, versionId);
  }

  async reviewPrincipal(ticket: string | undefined, versionId: string) {
    if (!ticket) throw unauthenticated();
    return this.sessionPrincipal(await this.tokens.verifyReviewTicket(ticket, versionId));
  }

  private async sessionPrincipal(claims: { sid: string; sub: string }): Promise<Principal> {
    const session = await this.db.authSession.findFirst({
      where: {
        id: claims.sid,
        userId: claims.sub,
        expiresAt: { gt: new Date() },
        user: activeUser,
      },
      select: { user: { select: { ...userSelect, department: { select: { path: true } } } } },
    });
    if (!session) throw new AppError(401, ErrorCode.TOKEN_INVALID, '登录状态无效');
    const { department, ...row } = session.user;
    const builtin = row.roles.filter(({ role }) => role.isBuiltin);
    return {
      user: currentUser(row),
      departmentPath: department.path,
      companyWide: builtin.some(({ role }) => companyRoles.has(role.code)),
      admin: builtin.some(({ role }) => role.code === 'admin'),
    };
  }

  private async issue(user: Principal['user'], sid: string, refreshId: string, expiresAt: Date) {
    const [accessToken, refreshToken] = await this.tokens.issue(user, sid, refreshId, expiresAt);
    return { data: { user, accessToken }, refreshToken, expiresAt };
  }
}
