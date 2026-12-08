import { randomBytes } from 'node:crypto';

import type { PlatformAccount, Prisma, PrismaClient } from '@prisma/client';
import {
  ErrorCode,
  type PlatformAccountInput,
  type PlatformAccountUpdate,
  platformAccountDtoSchema,
  platformAccountQuerySchema,
  platformPresetDtoSchema,
} from '@video/contracts';
import type { z } from 'zod';

import { AppError, notFound } from '../../shared/http.js';
import { visibleUsers } from '../../shared/visibility.js';
import type { Principal } from '../auth/identity.js';
import type { PlatformRegistry } from './platforms/registry.js';

const mockUnavailable = () =>
  new AppError(501, ErrorCode.PLATFORM_NOT_IMPLEMENTED, '真实平台接入即将支持，模拟发布需显式启用');
export const platformAccountScope = (actor: Principal) =>
  ({ deletedAt: null, createdBy: visibleUsers(actor) }) satisfies Prisma.PlatformAccountWhereInput;
const stamp = (value: Date | null) => value?.toISOString() ?? null;

function accountDto(row: PlatformAccount) {
  return platformAccountDtoSchema.parse({
    ...row,
    mode: 'MOCK',
    createdAt: stamp(row.createdAt),
    updatedAt: stamp(row.updatedAt),
    tokenExpiresAt: stamp(row.tokenExpiresAt),
    lastSyncAt: stamp(row.lastSyncAt),
    status:
      row.status === 'ACTIVE' && row.tokenExpiresAt && row.tokenExpiresAt.valueOf() < Date.now()
        ? 'EXPIRED'
        : row.status,
  });
}

export class PlatformsService {
  constructor(
    private readonly db: PrismaClient,
    private readonly actor: Principal,
    private readonly registry: PlatformRegistry,
  ) {}

  async presets() {
    return (await this.db.platformPreset.findMany({ orderBy: { code: 'asc' } })).map((row) =>
      platformPresetDtoSchema.parse({
        ...row,
        mode: 'MOCK',
        enabled: this.registry.enabled,
        createdAt: stamp(row.createdAt),
        updatedAt: stamp(row.updatedAt),
        maxSizeBytes: row.maxSizeBytes?.toString() ?? null,
      }),
    );
  }

  async list(query: z.output<typeof platformAccountQuerySchema>) {
    const where = {
      ...platformAccountScope(this.actor),
      platform: query.platform,
      status: query.status,
    };
    const [rows, total] = await this.db.$transaction(
      [
        this.db.platformAccount.findMany({
          where,
          orderBy: [{ createdAt: query.sortOrder }, { id: 'asc' }],
          skip: (query.page - 1) * query.pageSize,
          take: query.pageSize,
        }),
        this.db.platformAccount.count({ where }),
      ],
      { isolationLevel: 'RepeatableRead' },
    );
    return { items: rows.map(accountDto), total };
  }

  async create(input: PlatformAccountInput) {
    if (!this.registry.enabled) throw mockUnavailable();
    return accountDto(
      await this.db.platformAccount.create({ data: { ...input, createdById: this.actor.user.id } }),
    );
  }

  private async change(
    id: string,
    change: (tx: Prisma.TransactionClient, row: PlatformAccount) => Promise<PlatformAccount>,
  ) {
    const scope = { ...platformAccountScope(this.actor), id };
    return this.db.$transaction(async (tx) => {
      if (!(await tx.platformAccount.findFirst({ where: scope, select: { id: true } })))
        throw notFound();
      await tx.$queryRaw`SELECT "id" FROM "platform_accounts" WHERE "id" = ${id}::uuid FOR UPDATE`;
      const row = await tx.platformAccount.findFirst({ where: scope });
      if (!row) throw notFound();
      return accountDto(await change(tx, row));
    });
  }

  update(id: string, input: PlatformAccountUpdate) {
    return this.change(id, (tx, row) =>
      tx.platformAccount.update({
        where: { id },
        data: {
          displayName: input.displayName,
          status:
            input.disabled === true
              ? 'DISABLED'
              : input.disabled === false && row.status === 'DISABLED'
                ? 'INVALID'
                : row.status,
        },
      }),
    );
  }

  authorize(id: string) {
    if (!this.registry.enabled) throw mockUnavailable();
    return this.change(id, (tx, row) => {
      if (row.status === 'DISABLED')
        throw new AppError(409, ErrorCode.PUBLISH_TASK_STATUS_INVALID, '停用账号需先启用');
      const now = new Date();
      return tx.platformAccount.update({
        where: { id },
        data: {
          status: 'ACTIVE',
          externalUserId: 'mock:' + id,
          lastSyncAt: now,
          tokenExpiresAt: new Date(now.valueOf() + 3600000),
          scopes: ['mock:publish'],
          accessTokenEnc: this.registry.tokens?.seal(randomBytes(32).toString('hex')) ?? null,
          refreshTokenEnc: this.registry.tokens?.seal(randomBytes(32).toString('hex')) ?? null,
        },
      });
    });
  }

  async realAuthorization(id: string): Promise<never> {
    if (
      !(await this.db.platformAccount.findFirst({
        where: { ...platformAccountScope(this.actor), id },
        select: { id: true },
      }))
    )
      throw notFound();
    throw mockUnavailable();
  }
}
