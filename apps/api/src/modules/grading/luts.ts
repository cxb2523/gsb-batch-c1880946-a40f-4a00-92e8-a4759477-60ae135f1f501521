import type { Prisma, PrismaClient } from '@prisma/client';
import { type ColorGrade, ErrorCode } from '@video/contracts';

import { AppError } from '../../shared/http.js';
import { visibleAssets } from '../../shared/visibility.js';
import type { Principal } from '../auth/identity.js';

const usable = (actor: Principal) =>
  ({ ...visibleAssets(actor), status: 'READY', type: 'LUT' }) satisfies Prisma.AssetWhereInput;

export function listLuts(db: PrismaClient, actor: Principal, keyword?: string) {
  return db.asset.findMany({
    where: {
      ...usable(actor),
      name: keyword ? { contains: keyword, mode: 'insensitive' } : undefined,
    },
    select: { id: true, name: true },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
    take: 100,
  });
}

export async function resolveLuts(
  db: Prisma.TransactionClient,
  actor: Principal,
  grades: readonly ColorGrade[],
  lock = false,
) {
  const ids = [...new Set(grades.flatMap((grade) => (grade.lutAssetId ? [grade.lutAssetId] : [])))];
  if (!ids.length) return [];
  if (lock) {
    await db.$queryRaw`SELECT "id" FROM "assets" WHERE "id" = ANY(${ids}::uuid[]) ORDER BY "id" FOR SHARE`;
  }
  const rows = await db.asset.findMany({
    where: { ...usable(actor), id: { in: ids } },
    select: { id: true, storageKey: true },
    orderBy: { id: 'asc' },
  });
  if (rows.length !== ids.length)
    throw new AppError(404, ErrorCode.ASSET_NOT_FOUND, 'LUT 素材不存在或不可用');
  return rows;
}
