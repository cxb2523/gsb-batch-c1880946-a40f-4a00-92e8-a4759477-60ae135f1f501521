import { z } from 'zod';

import {
  boundedArray,
  decimalIntegerSchema,
  entityDtoFields,
  idSchema,
  isoDateTimeSchema,
  labelSchema,
  nonNegativeIntSchema,
  paginationQuerySchema,
  positiveIntSchema,
  progressSchema,
  sha256Schema,
} from '../common/scalars.js';
import {
  masterRenderStatusSchema,
  masterSpecKindSchema,
  platformAccountStatusSchema,
  platformCodeSchema,
  publishTaskStatusSchema,
} from '../domain-enums.js';
import { cropSchema } from './editor.js';

const platformAccountFields = z.object({
  platform: platformCodeSchema,
  displayName: z.string().trim().min(1).max(128),
});
export const platformAccountInputSchema = platformAccountFields.strict();
export const platformAccountDtoSchema = platformAccountFields
  .extend({
    ...entityDtoFields,
    externalUserId: z.string().nullable(),
    status: platformAccountStatusSchema,
    tokenExpiresAt: isoDateTimeSchema.nullable(),
    scopes: z.array(z.string()),
    lastSyncAt: isoDateTimeSchema.nullable(),
    mode: z.literal('MOCK'),
  })
  .strip();
export const platformAccountUpdateSchema = z
  .object({
    displayName: platformAccountFields.shape.displayName.optional(),
    disabled: z.boolean().optional(),
  })
  .strict();
export const platformAccountPageSchema = z.object({
  items: z.array(platformAccountDtoSchema),
  total: nonNegativeIntSchema,
});
export const platformAccountQuerySchema = paginationQuerySchema
  .extend({
    platform: platformCodeSchema.optional(),
    status: platformAccountStatusSchema.optional(),
  })
  .strict();
export const platformAuthorizationDtoSchema = z.object({ authorizationUrl: z.string().url() });

export const publishAspectRatioSchema = z.enum(['9:16', '1:1', '16:9']);
export const masterAspectRatioSchema = z.enum(['16:9', '9:16', '1:1', '4:3', '2.39:1']);
export const platformPresetDtoSchema = z.object({
  ...entityDtoFields,
  code: platformCodeSchema,
  displayName: labelSchema,
  maxDurationMs: positiveIntSchema.nullable(),
  maxSizeBytes: decimalIntegerSchema.nullable(),
  aspectRatios: z.array(z.string().min(1)),
  width: positiveIntSchema,
  height: positiveIntSchema,
  videoCodec: z.string(),
  audioCodec: z.string(),
  videoBitrate: positiveIntSchema,
  audioBitrate: positiveIntSchema,
  container: z.string(),
  titleMaxLen: positiveIntSchema,
  descMaxLen: nonNegativeIntSchema,
  tagMaxCount: nonNegativeIntSchema,
  mode: z.literal('MOCK'),
  enabled: z.boolean(),
});
export const publishPlanItemSchema = z
  .object({
    platform: platformCodeSchema,
    accountId: idSchema,
    aspectRatio: publishAspectRatioSchema,
    title: z.string().trim().min(1).max(255),
    description: z.string().optional(),
    coverAssetId: idSchema.nullable().optional(),
    tags: boundedArray(labelSchema, 30).default([]),
    topicIds: boundedArray(z.string().min(1), 30).default([]),
    publishAt: isoDateTimeSchema.nullable().optional(),
    crop: cropSchema.optional(),
  })
  .strict();
export const publishPlanInputSchema = z
  .object({
    masterRenderId: idSchema.optional(),
    items: boundedArray(publishPlanItemSchema, 50, 1),
  })
  .strict()
  .refine(
    ({ items }) =>
      new Set(items.map(({ platform, accountId }) => platform + ':' + accountId)).size ===
      items.length,
    { path: ['items'], message: '同一平台账号不能重复加入发布计划' },
  );
export const publishTaskDtoSchema = publishPlanItemSchema
  .omit({ publishAt: true, crop: true })
  .extend({
    ...entityDtoFields,
    versionId: idSchema,
    projectId: idSchema,
    status: publishTaskStatusSchema,
    scheduledAt: isoDateTimeSchema.nullable(),
    publishedAt: isoDateTimeSchema.nullable(),
    progress: progressSchema,
    platformTaskId: z.string().nullable(),
    publishUrl: z.string().url().nullable(),
    errorCode: z.string().nullable(),
    errorMessage: z.string().nullable(),
    retryCount: z.number().int().min(0).max(3),
    masterRenderId: idSchema.nullable(),
    createdById: idSchema,
    versionTitle: z.string(),
    accountName: z.string(),
    mode: z.literal('MOCK'),
    canRetry: z.boolean(),
    canCancel: z.boolean(),
  })
  .strip();
export const publishTaskListQuerySchema = paginationQuerySchema
  .extend({
    status: publishTaskStatusSchema.optional(),
    platform: platformCodeSchema.optional(),
    projectId: idSchema.optional(),
    sortBy: z.enum(['createdAt', 'scheduledAt', 'publishedAt']).default('createdAt'),
  })
  .strict();
export const publishTaskPageSchema = z.object({
  items: z.array(publishTaskDtoSchema),
  total: nonNegativeIntSchema,
});
export const publishSourcesSchema = z.object({
  width: positiveIntSchema,
  height: positiveIntSchema,
  previewUrl: z.string().url().nullable(),
  overrides: z.record(platformCodeSchema, z.object({ crop: cropSchema })),
  masters: z.array(
    z.object({ id: idSchema, name: z.string(), renderedAt: isoDateTimeSchema.nullable() }),
  ),
});
export const publishMockVideoSchema = z.object({
  title: z.string(),
  platform: platformCodeSchema,
  videoUrl: z.string().url(),
});

const evenDimension = positiveIntSchema.refine(
  (dimension) => dimension % 2 === 0,
  '分辨率须为正偶数',
);
const masterSpecFields = z
  .object({
    displayName: labelSchema,
    kind: masterSpecKindSchema.default('MASTER'),
    aspectRatio: masterAspectRatioSchema,
    width: evenDimension,
    height: evenDimension,
    fps: z.union([z.literal(24), z.literal(25), z.literal(30), z.literal(50), z.literal(60)]),
    videoCodec: z.enum(['h264', 'hevc', 'prores', 'av1']),
    videoBitrate: positiveIntSchema,
    audioCodec: z.enum(['aac', 'pcm']),
    audioBitrate: positiveIntSchema,
    audioChannels: z.union([z.literal(1), z.literal(2), z.literal(6)]),
    sampleRate: positiveIntSchema.default(48000),
    audioBitDepth: z
      .union([z.literal(16), z.literal(24), z.literal(32)])
      .nullable()
      .optional(),
    container: z.enum(['mp4', 'mov', 'mkv']),
    colorSpace: z.enum(['bt709', 'bt2020', 'srgb']),
    bitDepth: z.union([z.literal(8), z.literal(10)]),
    audioLoudness: z.number().min(-70).max(-5),
  })
  .strict();
export const masterSpecInputSchema = masterSpecFields.extend({
  code: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Z][A-Z0-9_]*$/),
});
export const masterSpecUpdateSchema = masterSpecInputSchema.partial();
export const masterEncodingSchema = masterSpecFields
  .omit({ displayName: true, kind: true, aspectRatio: true })
  .strip();
export const masterSpecDtoSchema = masterSpecInputSchema
  .required()
  .extend({ ...entityDtoFields, builtin: z.boolean() })
  .strip();
export const masterRenderInputSchema = z
  .object({ specIds: boundedArray(idSchema, 20, 1) })
  .strict();
export const masterRenderDtoSchema = z.object({
  ...entityDtoFields,
  versionId: idSchema,
  specId: idSchema,
  specName: z.string(),
  versionTitle: z.string(),
  versionNo: positiveIntSchema,
  projectId: idSchema,
  jobId: idSchema.nullable(),
  status: masterRenderStatusSchema,
  durationMs: nonNegativeIntSchema.nullable(),
  sizeBytes: decimalIntegerSchema.nullable(),
  checksum: sha256Schema.nullable(),
  sourceTimelineHash: sha256Schema.nullable(),
  stale: z.boolean(),
  progress: z.number().int().min(0).max(100),
  errorMessage: z.string().nullable(),
  renderedAt: isoDateTimeSchema.nullable(),
  createdById: idSchema,
});
export const masterListQuerySchema = paginationQuerySchema
  .extend({
    versionId: idSchema.optional(),
    specId: idSchema.optional(),
    status: masterRenderStatusSchema.optional(),
    sortBy: z.enum(['createdAt', 'updatedAt', 'renderedAt']).default('createdAt'),
  })
  .strict();
export const masterDownloadDtoSchema = z.object({
  url: z.string().url(),
  expiresAt: isoDateTimeSchema,
});
export const masterPageSchema = z.object({
  items: z.array(masterRenderDtoSchema),
  total: nonNegativeIntSchema,
});
export const masterDetailSchema = masterRenderDtoSchema.extend({
  download: masterDownloadDtoSchema.nullable(),
});
export const masterVersionOptionsSchema = z.array(
  z.object({
    id: idSchema,
    projectId: idSchema,
    projectName: z.string(),
    title: z.string(),
    versionNo: positiveIntSchema,
  }),
);
export const masterVersionSearchSchema = z
  .object({ keyword: z.string().trim().max(128).optional() })
  .strict();
export type PlatformAccountDto = z.infer<typeof platformAccountDtoSchema>;
export type PlatformPresetDto = z.infer<typeof platformPresetDtoSchema>;
export type PublishTaskDto = z.infer<typeof publishTaskDtoSchema>;
export type PublishPlanItem = z.input<typeof publishPlanItemSchema>;
export type PublishPlanInput = z.input<typeof publishPlanInputSchema>;
export type PublishTaskListQuery = z.input<typeof publishTaskListQuerySchema>;
export type PlatformAccountInput = z.input<typeof platformAccountInputSchema>;
export type PlatformAccountUpdate = z.input<typeof platformAccountUpdateSchema>;
export type MasterSpecDto = z.infer<typeof masterSpecDtoSchema>;
export type MasterRenderDto = z.infer<typeof masterRenderDtoSchema>;
export type MasterSpecInput = z.input<typeof masterSpecInputSchema>;
export type MasterSpecUpdate = z.input<typeof masterSpecUpdateSchema>;
export type MasterListQuery = z.input<typeof masterListQuerySchema>;
