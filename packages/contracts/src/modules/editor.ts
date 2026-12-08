import { z } from 'zod';

import {
  boundedArray,
  idSchema,
  isoDateTimeSchema,
  nonNegativeIntSchema,
  positiveIntSchema,
  progressSchema,
} from '../common/scalars.js';
import { mediaJobStatusSchema, platformCodeSchema } from '../domain-enums.js';

export const transitionTypeSchema = z.enum([
  'CUT',
  'DISSOLVE',
  'FADE_BLACK',
  'WIPE_LEFT',
  'FADE_WHITE',
  'WIPE_RIGHT',
  'SLIDE_UP',
  'SLIDE_DOWN',
  'ZOOM_IN',
  'ZOOM_OUT',
  'CIRCLE_OPEN',
  'DISSOLVE_PIXEL',
]);
export const phaseOneTransitions = ['CUT', 'DISSOLVE', 'FADE_BLACK', 'WIPE_LEFT'] as const;
export const phaseOneEffects = [
  'blur',
  'brightness',
  'contrast',
  'saturation',
  'grayscale',
  'invert',
] as const;

const signedUnit = z.number().min(-1).max(1);
const unit = z.number().min(0).max(1);
const finite = z.number().finite();
const nonNegative = finite.nonnegative();
const emptyParamsSchema = z.object({}).strict().default({});
export const effectSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('blur'), params: z.object({ radius: nonNegative }).strict() }),
  z.object({ type: z.literal('brightness'), params: z.object({ amount: signedUnit }).strict() }),
  z.object({ type: z.literal('contrast'), params: z.object({ amount: signedUnit }).strict() }),
  z.object({
    type: z.literal('saturation'),
    params: z.object({ amount: z.number().min(0).max(3) }).strict(),
  }),
  z.object({ type: z.literal('grayscale'), params: z.object({ amount: unit }).strict() }),
  z.object({ type: z.literal('invert'), params: emptyParamsSchema }),
  z.object({ type: z.literal('sharpen'), params: z.object({ amount: nonNegative }).strict() }),
  z.object({ type: z.literal('sepia'), params: z.object({ amount: unit }).strict() }),
  z.object({ type: z.literal('vignette'), params: z.object({ amount: unit }).strict() }),
  z.object({
    type: z.literal('chromatic_aberration'),
    params: z.object({ amount: nonNegative }).strict(),
  }),
  z.object({ type: z.literal('grain'), params: z.object({ amount: unit }).strict() }),
  z.object({ type: z.literal('rotate'), params: z.object({ degrees: finite }).strict() }),
  z.object({ type: z.literal('flip_h'), params: emptyParamsSchema }),
  z.object({ type: z.literal('flip_v'), params: emptyParamsSchema }),
  z.object({
    type: z.literal('letterbox'),
    params: z.object({ ratio: finite.positive() }).strict(),
  }),
  z.object({ type: z.literal('mosaic'), params: z.object({ size: positiveIntSchema }).strict() }),
  z.object({
    type: z.literal('blackwhite_threshold'),
    params: z.object({ threshold: unit }).strict(),
  }),
  z.object({ type: z.literal('audio_denoise'), params: z.object({ amount: unit }).strict() }),
  z.object({
    type: z.literal('audio_eq_3band'),
    params: z.object({ low: finite, mid: finite, high: finite }).strict(),
  }),
  z.object({
    type: z.literal('audio_compress'),
    params: z
      .object({
        threshold: finite,
        ratio: finite.min(1),
        attack: finite.positive(),
        release: finite.positive(),
      })
      .strict(),
  }),
  z.object({
    type: z.literal('audio_normalize'),
    params: z.object({ target: z.number().min(-70).max(-5) }).strict(),
  }),
  z.object({ type: z.literal('audio_reverb'), params: z.object({ amount: unit }).strict() }),
  z.object({ type: z.literal('audio_boost'), params: z.object({ amount: finite }).strict() }),
  z.object({ type: z.literal('audio_mono'), params: emptyParamsSchema }),
]);

const clipRefSchema = z.string().min(1).max(64);
const trackIdSchema = z.string().min(1).max(128);
const keyframeValueSchemas = {
  'transform.x': finite,
  'transform.y': finite,
  'transform.scale': finite.positive(),
  'transform.rotation': finite,
  'transform.opacity': unit,
  opacity: unit,
  volume: nonNegative,
};
export const keyframePathSchema = z.enum([
  'transform.x',
  'transform.y',
  'transform.scale',
  'transform.rotation',
  'transform.opacity',
  'opacity',
  'volume',
]);
export const cropSchema = z
  .object({
    x: unit,
    y: unit,
    w: unit.positive(),
    h: unit.positive(),
  })
  .strict()
  .refine(({ x, y, w, h }) => x + w <= 1 && y + h <= 1, '裁切框不能超出画面');
export const keyframeSchema = z
  .object({
    tMs: nonNegativeIntSchema,
    v: finite,
    easing: z.enum(['linear', 'ease', 'hold']).optional(),
  })
  .strict();

const mediaClipSchema = z
  .object({
    ref: clipRefSchema,
    assetId: idSchema,
    sourceInMs: nonNegativeIntSchema,
    sourceOutMs: positiveIntSchema,
    timelineStartMs: nonNegativeIntSchema,
    speed: finite.positive().default(1),
    volume: nonNegative.default(1),
    transform: z
      .object({ x: finite, y: finite, scale: finite.positive(), rotation: finite, opacity: unit })
      .strict()
      .optional(),
    crop: cropSchema.optional(),
    transition: z.object({ type: transitionTypeSchema }).strict().default({ type: 'CUT' }),
    transitionDurationMs: nonNegativeIntSchema.default(0),
    effects: boundedArray(effectSchema, 32).default([]),
    keyframes: z.record(keyframePathSchema, boundedArray(keyframeSchema, 64)).default({}),
  })
  .strict()
  .superRefine((clip, ctx) => {
    const duration = (clip.sourceOutMs - clip.sourceInMs) / clip.speed;
    if (!Number.isFinite(duration) || duration <= 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['sourceOutMs'],
        message: '出点必须晚于入点，且片段时长有效',
      });
    }
    if (
      clip.transitionDurationMs > duration ||
      (clip.transition.type === 'CUT' && clip.transitionDurationMs !== 0)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['transitionDurationMs'],
        message: '转场时长与片段或转场类型不匹配',
      });
    }
    for (const path of keyframePathSchema.options) {
      let last = -1;
      for (const [index, point] of (clip.keyframes[path] ?? []).entries()) {
        if (
          point.tMs <= last ||
          point.tMs > duration ||
          !keyframeValueSchemas[path].safeParse(point.v).success
        ) {
          ctx.addIssue({
            code: 'custom',
            path: ['keyframes', path, index],
            message: '关键帧时间或数值超出有效范围',
          });
        }
        last = point.tMs;
      }
    }
  });

export const subtitleStyleValueSchema = z
  .object({
    fontFamily: z.string().min(1).max(128).optional(),
    fontSize: positiveIntSchema.optional(),
    color: z
      .string()
      .regex(/^#[0-9a-f]{6}$/i)
      .optional(),
    outlineColor: z
      .string()
      .regex(/^#[0-9a-f]{6}$/i)
      .optional(),
    outlineWidth: nonNegative.optional(),
    x: unit.optional(),
    y: unit.optional(),
    alignment: z.enum(['left', 'center', 'right']).optional(),
  })
  .strict();
const subtitleClipSchema = z
  .object({
    ref: clipRefSchema,
    startMs: nonNegativeIntSchema,
    endMs: positiveIntSchema,
    text: z.string(),
    style: subtitleStyleValueSchema.default({}),
  })
  .strict()
  .refine(({ startMs, endMs }) => endMs > startMs, {
    path: ['endMs'],
    message: '字幕结束时间必须晚于开始时间',
  });

const trackFields = {
  id: trackIdSchema,
  order: nonNegativeIntSchema,
  muted: z.boolean().default(false),
  locked: z.boolean().default(false),
  visible: z.boolean().default(true),
};
const trackSchema = z.discriminatedUnion('type', [
  z
    .object({
      ...trackFields,
      type: z.literal('video'),
      blendMode: z.enum(['NORMAL', 'ADD', 'SCREEN', 'MULTIPLY', 'OVERLAY']).default('NORMAL'),
      clips: boundedArray(mediaClipSchema, 200),
    })
    .strict(),
  z
    .object({
      ...trackFields,
      type: z.literal('audio'),
      gain: finite.default(0),
      pan: signedUnit.default(0),
      clips: boundedArray(mediaClipSchema, 200),
    })
    .strict(),
  z
    .object({
      ...trackFields,
      type: z.literal('subtitle'),
      clips: boundedArray(subtitleClipSchema, 200),
    })
    .strict(),
]);

export const timelineSchema = z
  .object({
    version: z.literal(1),
    durationMs: nonNegativeIntSchema,
    fps: finite.positive(),
    width: positiveIntSchema,
    height: positiveIntSchema,
    tracks: boundedArray(trackSchema, 28),
    platformOverrides: z
      .record(platformCodeSchema, z.object({ crop: cropSchema }).strict())
      .default({}),
  })
  .strict()
  .superRefine(({ tracks }, ctx) => {
    const limits = { video: 8, audio: 16, subtitle: 4 };
    const counts = { video: 0, audio: 0, subtitle: 0 };
    const ids = new Set<string>();
    const refs = new Set<string>();
    for (const [i, track] of tracks.entries()) {
      counts[track.type] += 1;
      if (counts[track.type] > limits[track.type] || ids.has(track.id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['tracks', i, 'id'],
          message: '轨道数量超限或轨道 ID 重复',
        });
      }
      ids.add(track.id);
      for (const [j, clip] of track.clips.entries()) {
        if (refs.has(clip.ref))
          ctx.addIssue({
            code: 'custom',
            path: ['tracks', i, 'clips', j, 'ref'],
            message: '片段 ref 不可重复',
          });
        refs.add(clip.ref);
      }
    }
  });

export const timelineDtoSchema = z.object({
  timeline: timelineSchema,
  updatedAt: isoDateTimeSchema,
  lockedBy: idSchema.nullable().optional(),
});
export const saveTimelineInputSchema = timelineDtoSchema
  .pick({ timeline: true, updatedAt: true })
  .strict();
export const saveTimelineResultSchema = z.object({
  updatedAt: isoDateTimeSchema,
  snapshotId: idSchema,
});
export const snapshotDtoSchema = z.object({
  id: idSchema,
  versionId: idSchema,
  timeline: timelineSchema,
  label: z.string().nullable(),
  createdById: idSchema,
  createdAt: isoDateTimeSchema,
});
export const editorLockDtoSchema = z.object({
  versionId: idSchema,
  userId: idSchema,
  acquiredAt: isoDateTimeSchema,
  heartbeatAt: isoDateTimeSchema,
  displayName: z.string().optional(),
});
export const timelineSnapshotListSchema = z.array(snapshotDtoSchema.omit({ timeline: true }));
export const rollbackTimelineInputSchema = saveTimelineInputSchema.pick({ updatedAt: true });
export const editorVersionParamSchema = z.object({ id: idSchema });
export const editorSnapshotParamSchema = editorVersionParamSchema.extend({ sid: idSchema });
export const editorRenderParamSchema = editorVersionParamSchema.extend({ jobId: idSchema });
export const editorRenderResultSchema = z.object({
  id: idSchema,
  kind: z.enum(['preview', 'graded', 'export']),
  status: mediaJobStatusSchema,
  progress: progressSchema,
  url: z.string().url().nullable(),
  errorMessage: z.string().nullable(),
});
export const audioEnvelopeSchema = z
  .object({
    trackId: trackIdSchema,
    clipRef: clipRefSchema.nullable(),
    points: boundedArray(z.object({ tMs: nonNegativeIntSchema, v: unit }).strict(), 5000),
  })
  .strict()
  .refine(
    ({ points }) => points.every((point, i) => i === 0 || point.tMs > (points[i - 1]?.tMs ?? -1)),
    '音量包络时间点必须严格递增',
  );
export const saveAudioEnvelopesSchema = z
  .object({ envelopes: boundedArray(audioEnvelopeSchema, 64) })
  .strict();
export const renderPreviewInputSchema = z
  .object({
    timecodeMs: nonNegativeIntSchema.optional(),
    startMs: nonNegativeIntSchema.optional(),
    durationMs: positiveIntSchema.optional(),
  })
  .strict();
export const waveformDtoSchema = z.object({
  peaks: z.array(unit),
  sampleIntervalMs: positiveIntSchema,
});
export const assetFramesDtoSchema = z.object({
  frames: z.array(z.object({ timecodeMs: nonNegativeIntSchema, url: z.string().url() })),
});
export type Timeline = z.infer<typeof timelineSchema>;
export type TimelineInput = z.input<typeof timelineSchema>;
export type TimelineEffect = z.infer<typeof effectSchema>;
export type Keyframe = z.infer<typeof keyframeSchema>;
export type KeyframePath = z.infer<typeof keyframePathSchema>;
export type TimelineTrack = Timeline['tracks'][number];
export type MediaClip = z.infer<typeof mediaClipSchema>;
export type SubtitleClip = z.infer<typeof subtitleClipSchema>;
export type SaveTimelineInput = z.infer<typeof saveTimelineInputSchema>;
export type RenderPreviewInput = z.infer<typeof renderPreviewInputSchema>;
export type AudioEnvelope = z.infer<typeof audioEnvelopeSchema>;
