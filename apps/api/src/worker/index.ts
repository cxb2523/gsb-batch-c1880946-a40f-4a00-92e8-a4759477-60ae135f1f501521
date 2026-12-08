import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { availableParallelism } from 'node:os';
import { setTimeout } from 'node:timers/promises';
import { promisify } from 'node:util';
import { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { PlatformRegistry } from '../modules/publish/platforms/registry.js';

import { AssetStorage } from '../shared/asset-storage.js';
import { storageEnvSchema } from '../shared/storage.js';
import { runAIWorker } from './ai-queue.js';
import { runNext } from './process-asset.js';
import { recoverStale } from './queue.js';

const execFileAsync = promisify(execFile);

const toolConfig = z
  .object({ FFMPEG_PATH: z.string().min(1), FFPROBE_PATH: z.string().min(1) })
  .parse(process.env);

if (process.argv.includes('--check')) {
  for (const executable of Object.values(toolConfig)) {
    const { stdout } = await execFileAsync(executable, ['-version'], { timeout: 5000 });
    console.info(stdout.split('\n')[0]);
  }
} else {
  const settings = storageEnvSchema
    .extend({
      DATABASE_URL: z.string().url(),
      WORKER_ID: z.string().min(1).max(24).default('media'),
      WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(32).default(4),
    })
    .parse(process.env);
  const db = new PrismaClient({ datasourceUrl: settings.DATABASE_URL });
  const store = new AssetStorage(settings);
  const platforms = new PlatformRegistry();
  const workerId = settings.WORKER_ID + ':' + randomUUID();
  const shutdown = new AbortController();
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => shutdown.abort());
  let nextRecovery = 0;
  const loops = Math.min(settings.WORKER_CONCURRENCY, availableParallelism());
  try {
    await recoverStale(db);
    nextRecovery = Date.now() + 60000;
    console.info('媒体 worker 已启动，处理并发 ' + loops);
    await Promise.all([
      runAIWorker(db, store, toolConfig, shutdown.signal),
      ...Array.from({ length: loops }, async (_, index) => {
        let delay = 2000;
        while (!shutdown.signal.aborted) {
          try {
            if (index === 0 && Date.now() >= nextRecovery) {
              await recoverStale(db);
              nextRecovery = Date.now() + 60000;
            }
            if (await runNext(db, store, toolConfig, workerId, platforms)) {
              delay = 2000;
              continue;
            }
          } catch (error) {
            console.warn('媒体队列暂不可用', error instanceof Error ? error.name : 'Unknown');
          }
          await setTimeout(delay, undefined, { signal: shutdown.signal }).catch(() => undefined);
          delay = Math.min(10000, delay * 2);
        }
      }),
    ]);
  } finally {
    store.close();
    await db.$disconnect();
  }
}
