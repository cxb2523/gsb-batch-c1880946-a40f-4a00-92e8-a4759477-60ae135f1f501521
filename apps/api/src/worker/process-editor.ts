import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import type { MediaJob, PrismaClient } from '@prisma/client';

import type { LutDomain } from '../modules/grading/grade-to-ffmpeg.js';
import { validateEditorTimeline } from '../modules/versions/timeline-validation.js';
import type { AssetStorage } from '../shared/asset-storage.js';
import { editorJobParams, editorRenderKey } from '../shared/editor-render.js';
import { readCube } from './cube-lut.js';
import { compileEditorRender } from './editor-compiler.js';
import { type ToolConfig, execute, graphFileOption, probe } from './media-tools.js';
import { InvalidAsset, succeedEditorRender, touch } from './queue.js';
import { uploadHls } from './review-media.js';

export async function processEditor(
  db: PrismaClient,
  store: AssetStorage,
  config: ToolConfig,
  job: MediaJob,
) {
  const params = editorJobParams.parse(job.params);
  validateEditorTimeline(params.timeline);
  const master = params.master;
  const format = master?.encoding.container ?? 'mp4';
  const contentTypes = { mp4: 'video/mp4', mov: 'video/quicktime', mkv: 'video/x-matroska' };
  const folder = await mkdtemp(join(tmpdir(), 'videosystem-cut-'));
  const output = join(folder, 'cut.' + format);
  const key = master
    ? `masters/${master.id}/${job.id}/${job.attempt}.${format}`
    : editorRenderKey(job);
  const uploaded: string[] = [];
  let committed = false;
  let previous = 10;
  const heartbeat = setInterval(() => {
    void touch(db, job).catch(() => console.warn('渲染任务心跳写入失败', job.id));
  }, 15000);
  try {
    const inputs = [];
    for (const source of params.sources) {
      const path = join(folder, source.id + '.source');
      const { body } = await store.download(source.key);
      if (!(body instanceof Readable)) throw new Error('STORAGE_STREAM_INVALID');
      await pipeline(body, createWriteStream(path));
      inputs.push({ ...source, path });
    }
    const lutDomains = new Map<string, LutDomain>();
    for (const lut of params.luts ?? []) {
      const path = join(folder, lut.id + '.cube');
      try {
        const { body } = await store.download(lut.storageKey);
        if (!(body instanceof Readable)) throw new Error('STORAGE_STREAM_INVALID');
        await pipeline(body, createWriteStream(path));
      } catch (error) {
        // Corrupt/oversize cubes already surface as InvalidAsset from readCube; a missing or
        // unreadable stored LUT must also fail the render terminally with an explicit message
        // instead of burning retries or leaving a half-rendered job.
        if (error instanceof InvalidAsset) throw error;
        throw new InvalidAsset('LUT 文件缺失或无法从对象存储读取：' + lut.id);
      }
      const { source, domain } = await readCube(path);
      await writeFile(path, source, 'utf8');
      lutDomains.set(lut.id, domain);
    }
    const command = compileEditorRender(
      params.timeline,
      inputs,
      { ...params, lutDomains, output },
      await graphFileOption(config.FFMPEG_PATH),
    );
    await writeFile(join(folder, 'timeline.ffgraph'), command.graph, 'utf8');
    if (command.ass) await writeFile(join(folder, 'captions.ass'), command.ass, 'utf8');
    await touch(db, job, 10);
    const shortPreview = job.type === 'ROUGH_PREVIEW' && params.durationMs <= 30000;
    const timeout = (shortPreview ? 30 : 110) * 60000;
    await execute(
      config.FFMPEG_PATH,
      command.args,
      timeout,
      (us) => {
        const progress = Math.min(94, 10 + Math.floor((us / (1000 * params.durationMs)) * 84));
        if (progress > previous + 1) {
          previous = progress;
          void touch(db, job, progress).catch(() => console.warn('渲染进度写入失败', job.id));
        }
      },
      folder,
    );
    uploaded.push(key);
    await store.uploadFile(key, output, contentTypes[format]);
    if (params.hls) await uploadHls(store, config.FFMPEG_PATH, folder, output, key, uploaded);
    if (master) {
      const metadata = await probe(config, output, 'VIDEO');
      const sha256 = createHash('sha256');
      let sizeBytes = 0n;
      await pipeline(
        createReadStream(output),
        new Writable({
          write(chunk: Buffer, _encoding, done) {
            sizeBytes += BigInt(chunk.length);
            sha256.update(chunk);
            done();
          },
        }),
      );
      committed = await succeedEditorRender(db, job, key, params.gradeRevision, {
        params,
        durationMs: metadata.durationMs,
        checksum: sha256.digest('hex'),
        sizeBytes,
      });
    } else committed = await succeedEditorRender(db, job, key, params.gradeRevision);
  } finally {
    clearInterval(heartbeat);
    if (!committed) {
      for (const object of uploaded) await store.remove(object).catch(() => undefined);
    }
    await rm(folder, { recursive: true, force: true });
  }
}
