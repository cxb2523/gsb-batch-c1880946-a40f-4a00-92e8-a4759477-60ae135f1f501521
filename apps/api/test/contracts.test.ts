import { randomUUID } from 'node:crypto';

import { AssetSource, ProductionStage, VersionStatus } from '@prisma/client';
import {
  assetSourceSchema,
  boundedArray,
  boundedJsonObjectSchema,
  effectSchema,
  jsonMaxNodes,
  productionStageSchema,
  timelineSchema,
  transitionTypeSchema,
  uploadTicketInputSchema,
  versionStatusSchema,
  visibleProvenanceSchema,
} from '@video/contracts';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

describe('第 1 步共享契约', () => {
  it('与数据库枚举一致，并保留二期转场和特效取值', () => {
    expect(assetSourceSchema.options).toEqual(Object.values(AssetSource));
    expect(productionStageSchema.options).toEqual(Object.values(ProductionStage));
    expect(versionStatusSchema.options).toEqual(Object.values(VersionStatus));
    expect(transitionTypeSchema.options).toHaveLength(12);
    const effectTypes = effectSchema.options.map(({ shape }) => shape.type.value);
    expect(effectTypes.filter((type) => type.startsWith('audio_'))).toHaveLength(7);
    expect(effectTypes.filter((type) => !type.startsWith('audio_'))).toHaveLength(17);
    expect(effectTypes).toEqual(expect.arrayContaining(['flip_h', 'flip_v', 'letterbox']));
  });

  it('使用十进制字符串校验 20 GiB 上传边界', () => {
    const base = {
      filename: 'demo.mp4',
      mimeType: 'video/mp4',
      checksum: 'a'.repeat(64),
      type: 'VIDEO',
    };
    const sizeBytes = '21474836480';
    expect(uploadTicketInputSchema.parse({ ...base, sizeBytes }).sizeBytes).toBe(sizeBytes);
    for (const invalidSize of ['21474836481', '9223372036854775808', '0', 'invalid']) {
      expect(uploadTicketInputSchema.safeParse({ ...base, sizeBytes: invalidSize }).success).toBe(
        false,
      );
    }
  });

  it('给时间线里可由外部提交的数组设上界，并在超限时短路', () => {
    // Zod accumulates one issue per failing array element with no cap, so an
    // unbounded array lets a small request body allocate a large amount of
    // memory. Every externally supplied array must therefore carry a bound.
    //
    // The bound has to short-circuit, not just be recorded: a bare `.max()`
    // still validates every element afterwards, so 50k failing elements
    // produce 100k issues and ~63 MB of heap growth. `boundedArray` aborts
    // the parse instead, so the issue count stays at 1 no matter how many
    // elements were sent.
    const clip = {
      ref: 'clip-1',
      assetId: randomUUID(),
      sourceInMs: 0,
      sourceOutMs: 1000,
      timelineStartMs: 0,
      speed: 1,
      volume: 1,
    };
    const timeline = {
      version: 1,
      durationMs: 1000,
      fps: 30,
      width: 1280,
      height: 720,
      tracks: [{ id: 'track-1', order: 0, type: 'video', clips: [clip] }],
    };

    const manyEffects = Array.from({ length: 33 }, () => ({
      type: 'blur',
      params: { radius: 1 },
    }));
    expect(timelineSchema.safeParse(timeline).success).toBe(true);
    expect(
      timelineSchema.safeParse({
        ...timeline,
        tracks: [{ ...timeline.tracks[0], clips: [{ ...clip, effects: manyEffects }] }],
      }).success,
    ).toBe(false);

    const manyKeyframes = Array.from({ length: 65 }, (_, index) => ({ tMs: index, v: 0 }));
    expect(
      timelineSchema.safeParse({
        ...timeline,
        tracks: [
          {
            ...timeline.tracks[0],
            clips: [{ ...clip, keyframes: { 'transform.x': manyKeyframes } }],
          },
        ],
      }).success,
    ).toBe(false);

    const manyClips = Array.from({ length: 201 }, (_, index) => ({ ...clip, ref: 'c' + index }));
    expect(
      timelineSchema.safeParse({
        ...timeline,
        tracks: [{ ...timeline.tracks[0], clips: manyClips }],
      }).success,
    ).toBe(false);
  });

  it('超限时当场中止校验，不逐项累积 issue', () => {
    // A bare `.max()` only records "too_big" and then keeps validating every
    // element: 50k failing elements produced 100k issues and ~63 MB of heap
    // growth when measured. `boundedArray` must abort instead, so the issue
    // count stays flat no matter how many elements arrive.
    const element = z.object({ n: z.number() });
    const bounded = boundedArray(element, 10);
    const bare = z.array(element).max(10);

    const failing = Array.from({ length: 5000 }, () => ({ n: 'not-a-number' }));
    const boundedResult = bounded.safeParse(failing);
    const bareResult = bare.safeParse(failing);

    expect(boundedResult.success).toBe(false);
    expect(boundedResult.error?.issues.length).toBe(1);
    expect(boundedResult.error?.issues[0]?.code).toBe('too_big');
    // The bare schema keeps validating, so its issue count scales with the input.
    expect(bareResult.error?.issues.length).toBeGreaterThan(1000);

    // A valid array still passes, and the bound is not silently tightened.
    expect(bounded.safeParse(Array.from({ length: 10 }, (_, n) => ({ n }))).success).toBe(true);
    expect(bounded.safeParse(Array.from({ length: 11 }, (_, n) => ({ n }))).success).toBe(false);
  });

  it('给递归 JSON 设节点数与深度上限', () => {
    // The recursive JSON schema is the one place where an externally supplied
    // array length is not controlled by a per-field bound. A 1 MiB body of
    // invalid leaves produced ~350k issues, ~77 MB of heap growth and 4.7 s
    // of CPU when measured, so the object must be counted before validation.
    const wide = { k: Array.from({ length: 30000 }, () => 'x') };
    const result = boundedJsonObjectSchema.safeParse(wide);
    expect(result.success).toBe(false);
    expect(result.error?.issues.length).toBe(1);
    expect(result.error?.issues[0]?.message).toContain('节点数');

    let deep: unknown = 'leaf';
    for (let index = 0; index < 40; index += 1) deep = { k: deep };
    const deepResult = boundedJsonObjectSchema.safeParse(deep);
    expect(deepResult.success).toBe(false);
    expect(deepResult.error?.issues.length).toBe(1);
    expect(deepResult.error?.issues[0]?.message).toContain('嵌套深度');

    // Ordinary payloads are unaffected.
    expect(boundedJsonObjectSchema.safeParse({ a: 1, b: 'x', c: [1, 2] }).success).toBe(true);
  });

  it('把待遍历节点计入上界，超限时不读取容器子节点', () => {
    const siblings: Record<string, number> = {};
    for (let index = 0; index < jsonMaxNodes - 2; index += 1) siblings['k' + index] = 1;

    // The last root property is popped first. Its single child would exceed
    // the limit only when the siblings still on the stack are counted.
    const readChild = vi.fn(() => 1);
    const objectChild = Object.defineProperty({ k: 1 }, 'k', { get: readChild });
    const arrayChild = Object.defineProperty([1], 0, { get: readChild });
    for (const container of [objectChild, arrayChild]) {
      const result = boundedJsonObjectSchema.safeParse({ ...siblings, container });
      expect(result.success).toBe(false);
      expect(result.error?.issues).toHaveLength(1);
      expect(result.error?.issues[0]?.message).toContain('节点数');
      expect(readChild).not.toHaveBeenCalled();
    }

    // The root, the scalar siblings and the empty container fit exactly.
    expect(boundedJsonObjectSchema.safeParse({ ...siblings, container: {} }).success).toBe(true);
    expect(boundedJsonObjectSchema.safeParse({ ...siblings, container: [] }).success).toBe(true);
  });

  it('剔除普通素材读接口中的引擎实例标识和内部地址', () => {
    const provenance = {
      workflow: { id: randomUUID(), name: '演示', version: 1 },
      engine: {
        kind: 'LOCAL_COMFY',
        engineId: 'private-engine',
        baseUrl: 'http://internal.example.test',
      },
      models: [],
      params: {},
      inputs: [],
      generatedAt: '2026-12-03T00:00:00.000Z',
    };
    expect(visibleProvenanceSchema.parse(provenance).engine).toEqual({ kind: 'LOCAL_COMFY' });
  });
});
