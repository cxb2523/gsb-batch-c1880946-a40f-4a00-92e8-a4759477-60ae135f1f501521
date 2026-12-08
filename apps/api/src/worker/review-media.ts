import { createWriteStream } from 'node:fs';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import type { MediaJob, PrismaClient } from '@prisma/client';
import { z } from 'zod';

import type { AssetStorage } from '../shared/asset-storage.js';
import { hlsManifestName, hlsObjectKey, hlsSegmentName } from '../shared/editor-render.js';
import { type ToolConfig, execute } from './media-tools.js';
import { succeedReviewFrame, touch } from './queue.js';

export async function uploadHls(
  store: AssetStorage,
  ffmpeg: string,
  folder: string,
  output: string,
  key: string,
  uploaded: string[],
) {
  // FFmpeg HLS muxer, https://ffmpeg.org/ffmpeg-formats.html#hls-2 (2026-12-04).
  await execute(
    ffmpeg,
    [
      '-v',
      'error',
      '-nostdin',
      '-y',
      '-i',
      output,
      '-map',
      '0:v:0',
      '-map',
      '0:a:0',
      '-c',
      'copy',
      '-f',
      'hls',
      '-hls_time',
      '6',
      '-hls_playlist_type',
      'vod',
      '-hls_flags',
      'independent_segments',
      '-hls_segment_filename',
      'seg-%06d.ts',
      hlsManifestName,
    ],
    20 * 60 * 1000,
    undefined,
    folder,
  );
  const parts = (await readdir(folder)).filter((name) => hlsSegmentName.test(name));
  if (!parts.length) throw new Error('REVIEW_HLS_EMPTY');
  for (const part of [...parts, hlsManifestName]) {
    const object = hlsObjectKey(key, part);
    uploaded.push(object);
    await store.uploadFile(
      object,
      join(folder, part),
      part === hlsManifestName ? 'application/vnd.apple.mpegurl' : 'video/mp2t',
    );
  }
}

export const reviewFrameParams = z.object({
  sourceKey: z.string().min(1),
  timecodeMs: z.number().int().nonnegative(),
});

export async function processReviewFrame(
  db: PrismaClient,
  store: AssetStorage,
  config: ToolConfig,
  job: MediaJob,
) {
  const { sourceKey, timecodeMs } = reviewFrameParams.parse(job.params);
  const folder = await mkdtemp(join(tmpdir(), 'video-review-frame-'));
  const source = join(folder, 'preview.mp4');
  const frame = join(folder, 'frame.jpg');
  const key = `review-comments/${job.targetId}/${job.id}-${job.attempt}.jpg`;
  let uploaded = false;
  let succeeded = false;
  const heartbeat = setInterval(() => {
    void touch(db, job).catch(() => console.warn('审片截图任务心跳写入失败', job.id));
  }, 15000);
  try {
    const { body } = await store.download(sourceKey);
    if (!(body instanceof Readable)) throw new Error('STORAGE_STREAM_INVALID');
    await pipeline(body, createWriteStream(source));
    await touch(db, job, 30);
    // FFmpeg input -ss seeks and decodes to the requested timestamp, https://ffmpeg.org/ffmpeg.html#Main-options (2026-12-04).
    const capture = (seconds: number) =>
      execute(
        config.FFMPEG_PATH,
        [
          '-v',
          'error',
          '-nostdin',
          '-y',
          '-ss',
          seconds.toFixed(3),
          '-protocol_whitelist',
          'file,pipe',
          '-i',
          source,
          '-map',
          '0:v:0',
          '-vf',
          'scale=480:-2:force_original_aspect_ratio=decrease',
          '-frames:v',
          '1',
          '-threads',
          '1',
          '-update',
          '1',
          frame,
        ],
        45000,
      );
    await capture(timecodeMs / 1000);
    // MP4 duration can extend a fraction of a frame beyond the final presentation timestamp.
    if (!(await readdir(folder)).includes('frame.jpg'))
      await capture(Math.max(0, timecodeMs / 1000 - 0.1));
    uploaded = true;
    await store.uploadFile(key, frame, 'image/jpeg');
    succeeded = await succeedReviewFrame(db, job, key);
  } finally {
    clearInterval(heartbeat);
    if (uploaded && !succeeded) await store.remove(key).catch(() => undefined);
    await rm(folder, { recursive: true, force: true });
  }
}
