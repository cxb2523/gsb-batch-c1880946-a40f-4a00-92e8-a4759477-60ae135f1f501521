import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { PassThrough, Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import type { AIGenerationJob, AIGenerationOutput, Prisma } from '@prisma/client';
import { classifyAssetFile, storedProvenanceSchema } from '@video/contracts';
import { z } from 'zod';

import { type AIEngine, EngineError } from '../modules/ai/engine/types.js';
import type { AssetStorage } from '../shared/asset-storage.js';
import { type ToolConfig, probe } from './media-tools.js';

export const outputRefSchema = z.object({
  filename: z.string().min(1).max(255),
  folder: z.string().optional(),
  scope: z.string().optional(),
  nodeId: z.string().optional(),
});
const maxBytes = 512 * 1024 * 1024;
export const outputFormat = (filename: string) => classifyAssetFile(filename);

function checksum() {
  const hash = createHash('sha256');
  let size = 0;
  const stream = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      size += chunk.length;
      if (size > maxBytes) return done(new EngineError('生成文件超过 512 MiB'));
      hash.update(chunk);
      done(null, chunk);
    },
  });
  return { stream, result: () => ({ size, hash: hash.digest('hex') }) };
}

export async function ingestAIOutput(
  tx: Prisma.TransactionClient,
  store: AssetStorage,
  tools: ToolConfig,
  engine: AIEngine,
  job: AIGenerationJob,
  output: AIGenerationOutput,
) {
  if (output.ingested) return;
  const ref = outputRefSchema.parse(output.sourceRef);
  const fileType = outputFormat(ref.filename);
  if (!fileType || !['VIDEO', 'AUDIO', 'IMAGE', 'DOCUMENT', 'SUBTITLE'].includes(fileType.type))
    throw new EngineError('引擎生成的文件类型尚不支持');
  if (/[\\/]/.test(ref.filename) || ref.filename.includes('\0'))
    throw new EngineError('引擎生成的文件名无效');
  const { type, mimeType } = fileType;
  const key = `assets/${output.id}/original`;
  const folder = await mkdtemp(join(tmpdir(), 'videosystem-ai-output-'));
  const local = join(folder, 'source' + extname(ref.filename));
  let stored = false;
  let succeeded = false;
  try {
    const remote = await engine.fetchOutput(ref);
    if (remote.size !== undefined && remote.size > maxBytes) {
      remote.stream.destroy();
      throw new EngineError('生成文件超过 512 MiB');
    }
    const measurement = checksum();
    const pipe = new PassThrough();
    stored = true;
    const push = pipeline(remote.stream, measurement.stream, pipe);
    const upload = store.uploadStream(key, pipe, mimeType, remote.size).catch((error: unknown) => {
      pipe.destroy();
      throw error;
    });
    const results = await Promise.allSettled([push, upload]);
    for (const result of results) if (result.status === 'rejected') throw result.reason;
    const observed = measurement.result();
    if (!observed.size || (remote.size !== undefined && remote.size !== observed.size))
      throw new EngineError('生成文件大小校验失败');
    const copy = await store.download(key);
    if (!(copy.body instanceof Readable)) throw new EngineError('无法校验对象存储中的生成文件');
    const readback = checksum();
    await pipeline(copy.body, readback.stream, createWriteStream(local));
    const actual = readback.result();
    if (observed.size !== actual.size || observed.hash !== actual.hash)
      throw new EngineError('生成文件 SHA-256 或字节数与对象存储不一致');
    const metadata =
      type === 'AUDIO' || type === 'VIDEO' || type === 'IMAGE'
        ? await probe(tools, local, type)
        : null;
    if (
      (metadata?.durationMs ?? 0) > 60000 ||
      Math.max(metadata?.width ?? 0, metadata?.height ?? 0) > 1920 ||
      Math.min(metadata?.width ?? 0, metadata?.height ?? 0) > 1080
    )
      throw new EngineError('生成产出超出单次限制（60 秒、1080p）');
    const existing = storedProvenanceSchema.parse(output.provenance);
    const provenance = {
      ...existing,
      ...(metadata?.durationMs ? { durationSec: metadata.durationMs / 1000 } : {}),
      ...(metadata?.width && metadata.height
        ? { resolution: `${metadata.width}x${metadata.height}` }
        : {}),
    };
    const asset = await tx.asset.upsert({
      where: { id: output.id },
      update: {},
      create: {
        id: output.id,
        type,
        mimeType,
        status: 'UPLOADED',
        storageKey: key,
        name: ref.filename,
        originalName: ref.filename,
        sizeBytes: observed.size,
        checksum: observed.hash,
        uploadedById: job.createdById,
        departmentId: job.departmentId,
        source: 'AI_GENERATED',
        generatedByJobId: job.id,
        provenance,
      },
    });
    await tx.mediaJob.upsert({
      where: { idempotencyKey: 'ai-preview:' + output.id },
      update: {},
      create: {
        idempotencyKey: 'ai-preview:' + output.id,
        targetId: asset.id,
        targetType: 'ASSET',
        type: 'PROXY_TRANSCODE',
        params: {},
      },
    });
    await tx.aIGenerationOutput.update({
      where: { id: output.id },
      data: {
        ingested: true,
        ingestedAt: new Date(),
        assetId: asset.id,
        provenance,
        sizeBytes: observed.size,
      },
    });
    succeeded = true;
  } finally {
    if (stored && !succeeded) await store.remove(key).catch(() => undefined);
    await rm(folder, { recursive: true, force: true });
  }
}
