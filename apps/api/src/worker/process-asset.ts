import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import type { Asset, MediaJob, Prisma, PrismaClient } from '@prisma/client';
import { idSchema, uploadedPartSchema } from '@video/contracts';
import { z } from 'zod';

import type { AssetStorage } from '../shared/asset-storage.js';
import { PlatformRegistry } from '../modules/publish/platforms/registry.js';
import { isEditorJob } from '../shared/editor-render.js';
import { readCube } from './cube-lut.js';
import { type ToolConfig, probe, thumbnail, transcode, waveform } from './media-tools.js';
import { processEditor } from './process-editor.js';
import {
  InvalidAsset,
  assetStage,
  claim,
  fail,
  isPublishJob,
  isReviewFrame,
  succeed,
  touch,
} from './queue.js';
import { exportPlatformMedia, uploadPlatformMedia } from './publish-media.js';
import { processReviewFrame } from './review-media.js';

const uploadParams = z.object({
  ticketId: idSchema,
  parts: z.array(uploadedPartSchema).min(1).max(10000),
});

async function download(store: AssetStorage, asset: Asset, path: string) {
  const { body, size } = await store.download(asset.storageKey);
  if (!(body instanceof Readable)) throw new Error('STORAGE_STREAM_INVALID');
  if (size !== undefined && BigInt(size) !== asset.sizeBytes) {
    body.destroy();
    throw new InvalidAsset('文件大小校验失败');
  }
  const sha256 = createHash('sha256');
  const limit = Number(asset.sizeBytes);
  let received = 0;
  await pipeline(
    body,
    new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        received += chunk.length;
        if (received > limit) return callback(new InvalidAsset('文件大小超过上传申报值'));
        sha256.update(chunk);
        callback(null, chunk);
      },
    }),
    createWriteStream(path),
  );
  if (received !== limit || sha256.digest('hex') !== asset.checksum) {
    throw new InvalidAsset('SHA-256 或文件大小校验失败');
  }
}

async function validateDocument(asset: Asset, path: string) {
  if (asset.type === 'LUT') {
    await readCube(path);
    return;
  }
  const file = await open(path);
  let sample: Buffer;
  try {
    const header = Buffer.alloc(64 * 1024);
    const { bytesRead } = await file.read(header, 0, header.length, 0);
    sample = header.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
  if (asset.mimeType === 'application/pdf') {
    if (!sample.toString('ascii', 0, 5).startsWith('%PDF-'))
      throw new InvalidAsset('PDF 文件签名不匹配');
    return;
  }
  const text = sample.toString('utf8').replace(/^\uFEFF/, '');
  if (text.includes('\0')) throw new InvalidAsset('文本素材格式无效');
  if (
    asset.type === 'SUBTITLE' &&
    !(
      text.startsWith('WEBVTT') ||
      /^\s*\[Script Info\]/i.test(text) ||
      /\d{2}:\d{2}:\d{2}[,.]\d{3}\s+-->/.test(text)
    )
  )
    throw new InvalidAsset('字幕文件格式无效');
}

async function processAsset(
  db: PrismaClient,
  store: AssetStorage,
  config: ToolConfig,
  job: MediaJob,
) {
  if (job.type !== 'PROXY_TRANSCODE' || job.targetType !== 'ASSET') {
    throw new Error('MEDIA_JOB_NOT_IMPLEMENTED: ' + job.type);
  }
  const asset = await db.asset.findUniqueOrThrow({ where: { id: job.targetId, deletedAt: null } });
  const folder = await mkdtemp(join(tmpdir(), 'videosystem-asset-'));
  const input = join(folder, 'source');
  const outputKeys: string[] = [];
  const prefix = 'assets/' + asset.id + '/derived/' + job.id + '-' + job.attempt + '/';
  const publishFile = async (name: string, contentType: string) => {
    const key = prefix + name;
    outputKeys.push(key);
    await store.uploadFile(key, join(folder, name), contentType);
    return key;
  };
  let lastProgress = 20;
  const heartbeat = setInterval(() => {
    void touch(db, job).catch(() => console.warn('媒体任务心跳写入失败', job.id));
  }, 15000);
  let published = false;
  try {
    const finalization = uploadParams.safeParse(job.params);
    if (finalization.success) {
      const { ticketId, parts } = finalization.data;
      const ticket = await db.uploadTicket.findFirstOrThrow({
        where: { id: ticketId, assetId: asset.id, status: 'COMPLETED' },
        select: { storageUploadId: true },
      });
      await store.finish(asset.storageKey, ticket.storageUploadId, parts);
    } else if (typeof job.params === 'object' && job.params && 'ticketId' in job.params) {
      throw new Error('UPLOAD_JOB_PARAMS_INVALID');
    }
    await assetStage(db, job, 'UPLOADED', 5);
    await assetStage(db, job, 'SCANNING', 10);
    await download(store, asset, input);

    let result: Prisma.AssetUpdateInput = {};
    if (asset.type === 'AUDIO' || asset.type === 'VIDEO' || asset.type === 'IMAGE') {
      const metadata = await probe(config, input, asset.type);
      result = metadata;
      await assetStage(db, job, 'PROCESSING', 20);
      if (asset.type === 'AUDIO' || asset.type === 'VIDEO') {
        const ext = asset.type === 'VIDEO' ? 'proxy.mp4' : 'proxy.m4a';
        await transcode(config, input, join(folder, ext), asset.type, (us) => {
          if (!metadata.durationMs) return;
          const progress = Math.min(78, 20 + Math.floor((58 * us) / (1000 * metadata.durationMs)));
          if (progress > lastProgress + 1) {
            lastProgress = progress;
            void touch(db, job, progress).catch(() => console.warn('媒体进度写入失败', job.id));
          }
        });
        result.proxyKey = await publishFile(
          ext,
          asset.type === 'AUDIO' ? 'audio/mp4' : 'video/mp4',
        );
      }
      await touch(db, job, 80);
      if (asset.type === 'VIDEO' || asset.type === 'IMAGE') {
        await thumbnail(config, input, join(folder, 'poster.jpg'), 720);
        result.posterKey = await publishFile('poster.jpg', 'image/jpeg');
        await thumbnail(config, input, join(folder, 'thumbnail.jpg'), 320);
        result.thumbnailKey = await publishFile('thumbnail.jpg', 'image/jpeg');
        if (asset.type === 'IMAGE') result.proxyKey = result.posterKey;
      }
      if (metadata.audioChannels) {
        await waveform(config, input, join(folder, 'waveform.png'));
        result.waveformKey = await publishFile('waveform.png', 'image/png');
      }
    } else {
      await validateDocument(asset, input);
      await assetStage(db, job, 'PROCESSING', 80);
    }
    await touch(db, job, 95);
    published = await succeed(db, job, result);
  } finally {
    clearInterval(heartbeat);
    try {
      if (!published) await Promise.allSettled(outputKeys.map((key) => store.remove(key)));
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  }
}

export async function runNext(
  db: PrismaClient,
  store: AssetStorage,
  config: ToolConfig,
  workerId: string,
  platforms?: PlatformRegistry,
) {
  const job = await claim(db, workerId);
  if (!job) return false;
  try {
    if (isEditorJob(job)) await processEditor(db, store, config, job);
    else if (isReviewFrame(job)) await processReviewFrame(db, store, config, job);
    else if (isPublishJob(job)) {
      if (job.type === 'PLATFORM_EXPORT') await exportPlatformMedia(db, store, config, job);
      else await uploadPlatformMedia(db, store, platforms ?? new PlatformRegistry(), job);
    } else await processAsset(db, store, config, job);
  } catch (error) {
    await fail(db, job, error);
  }
  return true;
}
