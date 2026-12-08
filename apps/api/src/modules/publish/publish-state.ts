import { cropSchema, idSchema, isoDateTimeSchema } from '@video/contracts';
import { z } from 'zod';

export const publishInputSnapshot = z.object({
  assetIds: z.array(idSchema),
  masterKey: z.string().min(1),
  coverKey: z.string().min(1).nullable(),
  timelineWidth: z.number().int().positive(),
  timelineHeight: z.number().int().positive(),
  sourceColorSpace: z.enum(['bt709', 'bt2020', 'srgb']),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  videoBitrate: z.number().int().positive(),
  audioBitrate: z.number().int().positive(),
  maxDurationMs: z.number().int().positive().nullable(),
  maxSizeBytes: z.string().regex(/^\d+$/).nullable(),
  crop: cropSchema.optional(),
});
export const publishWorkState = publishInputSnapshot.extend({
  mediaId: z.string().optional(),
  submittedAt: isoDateTimeSchema.optional(),
  lastCallAt: isoDateTimeSchema.optional(),
  platformUrl: z.string().url().optional(),
});
export const publishJobType = { export: 'PLATFORM_EXPORT', upload: 'PLATFORM_UPLOAD' } as const;
export const publishRetryLimit = 3;
export const publishJobKey = (taskId: string, kind: keyof typeof publishJobType) =>
  'publish:' + taskId + ':' + kind;
export const normalPublishErrors = new Set<string>([
  'PLATFORM_RATE_LIMITED',
  'PLATFORM_TEMPORARY_ERROR',
  'PLATFORM_EXPORT_FAILED',
]);
export const cancelablePublishStates = [
  'PENDING_EXPORT',
  'EXPORTING',
  'EXPORTED',
  'PUBLISHING',
] as const;
