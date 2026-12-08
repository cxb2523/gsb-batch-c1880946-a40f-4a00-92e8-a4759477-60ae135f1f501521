import { randomUUID } from 'node:crypto';

import type { Prisma, PrismaClient, UploadTicket } from '@prisma/client';
import {
  ErrorCode,
  type UploadTicketInput,
  type UploadedPart,
  classifyAssetFile,
  lutMaxBytes,
} from '@video/contracts';

import { type AssetStorage, storageError, uploadUrlTtl } from '../../shared/asset-storage.js';
import { AppError, notFound, type requestAudit } from '../../shared/http.js';
import type { Principal } from '../auth/identity.js';

const mib = 1024 * 1024;
const ticketLifetime = (uploadUrlTtl - 30) * 1000;
const txOptions = { maxWait: 12000, timeout: 45000 };
type Audit = ReturnType<typeof requestAudit>;

function invalid(message: string, status = 409) {
  return new AppError(status, ErrorCode.ASSET_UPLOAD_INVALID, message);
}
function storageUnavailable() {
  return new AppError(503, ErrorCode.STORAGE_UNAVAILABLE, '对象存储暂不可用，请稍后重试');
}
function validate(input: UploadTicketInput) {
  const type = classifyAssetFile(input.filename, input.mimeType);
  if (!type || type.type !== input.type)
    throw invalid('文件扩展名、MIME 与素材类型不匹配或不在白名单内', 400);
  if (input.type === 'LUT' && BigInt(input.sizeBytes) > BigInt(lutMaxBytes))
    throw invalid('LUT 文件超过 32 MiB', 400);
}
function partCount(ticket: UploadTicket) {
  return Math.ceil(Number(ticket.sizeBytes) / ticket.partSize);
}
function partLength(ticket: UploadTicket, number: number) {
  return Math.min(ticket.partSize, Number(ticket.sizeBytes) - (number - 1) * ticket.partSize);
}
function plainParts(parts: UploadedPart[]) {
  return parts.map(({ partNumber, etag }) => ({ partNumber, etag }));
}
async function lockUpload(tx: Prisma.TransactionClient, owner: string, checksum: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${owner + ':' + checksum}, 0))`;
}

export class UploadService {
  constructor(
    private readonly db: PrismaClient,
    private readonly store: AssetStorage,
    private readonly actor: Principal,
  ) {}

  async ticket(input: UploadTicketInput) {
    validate(input);
    const owner = this.actor.user.id;
    const sizeBytes = BigInt(input.sizeBytes);
    const expiresAt = new Date(Date.now() + ticketLifetime);
    let opened: { key: string; id: string } | undefined;
    try {
      const result = await this.db.$transaction(async (tx) => {
        await lockUpload(tx, owner, input.checksum);
        const existing = await tx.uploadTicket.findFirst({
          where: {
            uploadedById: owner,
            checksum: input.checksum,
            sizeBytes,
            type: input.type,
            mimeType: input.mimeType,
            status: 'OPEN',
            asset: { deletedAt: null },
          },
          orderBy: { createdAt: 'desc' },
        });
        if (existing) {
          const parts = await this.store.parts(existing.storageKey, existing.storageUploadId);
          const current = await tx.uploadTicket.update({
            where: { id: existing.id },
            data: { expiresAt },
          });
          return { ticket: current, parts };
        }

        const id = randomUUID();
        const storageKey = 'assets/' + id + '/original';
        const storageUploadId = await this.store.open(storageKey, input.mimeType);
        opened = { key: storageKey, id: storageUploadId };
        const departmentId = this.actor.user.departmentId;
        const common = {
          storageKey,
          originalName: input.filename,
          mimeType: input.mimeType,
          sizeBytes,
          checksum: input.checksum,
          type: input.type,
          uploadedById: owner,
          departmentId,
        };
        await tx.asset.create({
          data: { id, name: Array.from(input.filename).slice(0, 255).join(''), ...common },
        });
        const ticket = await tx.uploadTicket.create({
          data: {
            ...common,
            assetId: id,
            storageUploadId,
            partSize: sizeBytes < 8n * 1024n ** 3n ? 8 * mib : 16 * mib,
            expiresAt,
          },
        });
        return { ticket, parts: [] };
      }, txOptions);
      opened = undefined;
      const { ticket, parts } = result;
      const complete = new Set(parts.map((item) => item.partNumber));
      const missing = Array.from({ length: partCount(ticket) }, (_, index) => index + 1).filter(
        (part) => !complete.has(part),
      );
      const uploadUrls = await Promise.all(
        missing.map(async (partNumber) => ({
          partNumber,
          url: await this.store.signPart(
            ticket.storageKey,
            ticket.storageUploadId,
            partNumber,
            partLength(ticket, partNumber),
          ),
        })),
      );
      return {
        uploadId: ticket.id,
        partSize: ticket.partSize,
        uploadedParts: plainParts(parts),
        expireAt: ticket.expiresAt.toISOString(),
        uploadUrls,
      };
    } catch (error) {
      if (opened) await this.store.abort(opened.key, opened.id).catch(() => undefined);
      if (error instanceof AppError) throw error;
      throw storageUnavailable();
    }
  }

  async parts(id: string) {
    const ticket = await this.find(this.db, id);
    if (ticket.status !== 'OPEN') return { uploadedParts: [] };
    try {
      return {
        uploadedParts: plainParts(
          await this.store.parts(ticket.storageKey, ticket.storageUploadId),
        ),
      };
    } catch {
      throw storageUnavailable();
    }
  }

  async complete(id: string, submitted: UploadedPart[], audit: Audit) {
    return this.db.$transaction(async (tx) => {
      const initial = await this.find(tx, id);
      await lockUpload(tx, initial.uploadedById, initial.checksum);
      const ticket = await this.find(tx, id);
      const asset = ticket.asset;
      if (!asset || asset.deletedAt) throw notFound();
      if (ticket.status === 'COMPLETED') return { assetId: asset.id, status: asset.status };
      if (ticket.status !== 'OPEN') throw invalid('上传票据已关闭');
      let parts: Awaited<ReturnType<AssetStorage['parts']>>;
      try {
        parts = await this.store.parts(ticket.storageKey, ticket.storageUploadId);
      } catch (error) {
        if (storageError(error, 'NoSuchUpload')) throw invalid('存储端找不到此上传，请重新申请');
        throw storageUnavailable();
      }
      const count = partCount(ticket);
      const byNumber = new Map(submitted.map((part) => [part.partNumber, part.etag]));
      if (
        byNumber.size !== count ||
        parts.length !== count ||
        parts.some(
          (part) =>
            part.partNumber > count ||
            part.size !== partLength(ticket, part.partNumber) ||
            byNumber.get(part.partNumber)?.replaceAll('"', '') !== part.etag.replaceAll('"', ''),
        )
      )
        throw new AppError(
          409,
          ErrorCode.UPLOAD_PARTS_INCOMPLETE,
          '分片缺失或大小、ETag 不一致，请重新查询上传进度',
        );
      await tx.uploadTicket.update({ where: { id }, data: { status: 'COMPLETED' } });
      await tx.mediaJob.create({
        data: {
          type: 'PROXY_TRANSCODE',
          targetType: 'ASSET',
          targetId: asset.id,
          idempotencyKey: 'upload:' + id,
          params: { ticketId: id, parts: plainParts(parts) },
        },
      });
      await tx.auditLog.create({
        data: {
          ...audit,
          actorId: this.actor.user.id,
          action: 'ASSET_UPLOAD_SUBMITTED',
          targetType: 'Asset',
          targetId: asset.id,
          after: { departmentId: ticket.departmentId, sizeBytes: ticket.sizeBytes.toString() },
        },
      });
      return { assetId: asset.id, status: asset.status };
    }, txOptions);
  }

  private async find(tx: Prisma.TransactionClient, id: string) {
    const ticket = await tx.uploadTicket.findFirst({
      where: { id, uploadedById: this.actor.user.id },
      include: { asset: { select: { id: true, status: true, deletedAt: true } } },
    });
    if (!ticket || ticket.asset?.deletedAt) throw notFound();
    return ticket;
  }
}
