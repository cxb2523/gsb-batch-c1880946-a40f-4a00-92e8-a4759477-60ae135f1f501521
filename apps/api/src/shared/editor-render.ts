import type { MediaJob } from '@prisma/client';
import {
  colorGradeInputSchema,
  idSchema,
  isoDateTimeSchema,
  masterEncodingSchema,
  timelineSchema,
} from '@video/contracts';
import { z } from 'zod';

export const editorJobParams = z.object({
  timeline: timelineSchema,
  startMs: z.number().int().nonnegative(),
  durationMs: z.number().int().positive(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  hls: z.literal(true).optional(),
  grades: z.array(colorGradeInputSchema).optional(),
  luts: z.array(z.object({ id: z.string().uuid(), storageKey: z.string().min(1) })).optional(),
  gradeRevision: isoDateTimeSchema.optional(),
  master: z.object({ id: idSchema, encoding: masterEncodingSchema }).optional(),
  sources: z.array(
    z.object({
      id: z.string().uuid(),
      key: z.string().min(1),
      type: z.enum(['VIDEO', 'AUDIO', 'IMAGE']),
      audio: z.boolean(),
    }),
  ),
});

export const editorRenderKey = (job: MediaJob) =>
  `versions/${job.targetId}/renders/${job.id}/${job.attempt}.mp4`;
export const hlsMinDurationMs = 5 * 60 * 1000;
export const hlsObjectKey = (key: string, file: string) => key.replace(/\.mp4$/, '/hls/' + file);
export const hlsManifestName = 'index.m3u8';
export const hlsSegmentName = /^seg-\d{6,}\.ts$/;
export function isEditorJob(job: MediaJob) {
  return (
    job.targetType === 'VERSION' &&
    (job.type === 'ROUGH_PREVIEW' || job.type === 'GRADED_PROXY' || job.type === 'MASTER_EXPORT')
  );
}
