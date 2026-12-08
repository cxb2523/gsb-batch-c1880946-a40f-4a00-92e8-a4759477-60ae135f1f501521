import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import type { AIGenerationJob, PrismaClient } from '@prisma/client';
import { type WorkflowGraph, workflowGraphSchema } from '@video/contracts';

import { workflowImagePorts } from '../modules/ai/engine/registry.js';
import { type AIEngine, EngineError } from '../modules/ai/engine/types.js';
import type { AssetStorage } from '../shared/asset-storage.js';

const imageLimit = 32 * 1024 * 1024;

export async function stageAIInputs(
  db: PrismaClient,
  store: AssetStorage,
  engine: AIEngine,
  job: AIGenerationJob,
  graph: unknown,
  inputs: { assetId: string; role: string }[],
): Promise<WorkflowGraph> {
  const result = workflowGraphSchema.parse(graph);
  if (!inputs.length) return result;
  if (!engine.uploadImage || !job.externalId)
    throw new EngineError('当前引擎无法读取图片素材输入', [], 501);
  const ports = new Map(workflowImagePorts(result).map((port) => [port.role, port]));
  const folder = await mkdtemp(join(tmpdir(), 'videosystem-ai-input-'));
  try {
    for (const [index, { assetId, role }] of inputs.entries()) {
      const port = ports.get(role);
      if (!port) throw new EngineError('图片绑定与工作流节点不匹配');
      const asset = await db.asset.findFirst({
        where: { id: assetId, type: 'IMAGE', status: 'READY', deletedAt: null },
        select: { originalName: true, storageKey: true, sizeBytes: true },
      });
      if (!asset || asset.sizeBytes > imageLimit)
        throw new EngineError('输入图片不可用或超过 32 MiB');
      const ext = extname(asset.originalName).toLowerCase();
      if (!['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(ext))
        throw new EngineError('输入图片格式不支持');
      const filename = `vs-${job.externalId}-${index}${ext}`;
      const path = join(folder, filename);
      const { body } = await store.download(asset.storageKey);
      if (!(body instanceof Readable)) throw new EngineError('输入图片流格式无效');
      let size = 0;
      await pipeline(
        body,
        new Transform({
          transform(chunk: Buffer, _encoding, callback) {
            size += chunk.length;
            if (size > imageLimit) return callback(new EngineError('输入图片超过 32 MiB'));
            callback(null, chunk);
          },
        }),
        createWriteStream(path),
      );
      if (BigInt(size) !== asset.sizeBytes) throw new EngineError('输入图片大小校验失败');
      port.node.params[port.name] = await engine.uploadImage(filename, path);
    }
    return result;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
