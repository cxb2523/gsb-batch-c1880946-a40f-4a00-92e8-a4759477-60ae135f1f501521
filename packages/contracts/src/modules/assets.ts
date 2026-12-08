import { z } from 'zod';

import {
  boundedArray,
  decimalIntegerSchema,
  entityDtoFields,
  idParamSchema,
  idSchema,
  isoDateTimeSchema,
  labelSchema,
  nonNegativeIntSchema,
  paginationQuerySchema,
  positiveIntSchema,
  progressSchema,
  queryBooleanSchema,
  sha256Schema,
} from '../common/scalars.js';
import {
  assetSourceSchema,
  assetStatusSchema,
  assetTypeSchema,
  rightsTypeSchema,
  selectionSchema,
} from '../domain-enums.js';
import { visibleProvenanceSchema } from './ai.js';
import { pageOf } from './identity.js';

const fileTypes: Record<string, readonly [z.infer<typeof assetTypeSchema>, string, ...string[]]> = {
  mp4: ['VIDEO', 'video/mp4'],
  mov: ['VIDEO', 'video/quicktime'],
  mkv: ['VIDEO', 'video/x-matroska'],
  webm: ['VIDEO', 'video/webm'],
  avi: ['VIDEO', 'video/x-msvideo', 'video/avi'],
  wav: ['AUDIO', 'audio/wav', 'audio/x-wav', 'audio/wave'],
  mp3: ['AUDIO', 'audio/mpeg', 'audio/mp3'],
  flac: ['AUDIO', 'audio/flac', 'audio/x-flac'],
  m4a: ['AUDIO', 'audio/mp4', 'audio/x-m4a'],
  ogg: ['AUDIO', 'audio/ogg', 'application/ogg'],
  jpg: ['IMAGE', 'image/jpeg'],
  jpeg: ['IMAGE', 'image/jpeg'],
  png: ['IMAGE', 'image/png'],
  webp: ['IMAGE', 'image/webp'],
  gif: ['IMAGE', 'image/gif'],
  srt: ['SUBTITLE', 'application/x-subrip', 'text/plain'],
  vtt: ['SUBTITLE', 'text/vtt', 'text/plain'],
  ass: ['SUBTITLE', 'text/x-ssa', 'text/plain', 'application/x-ass'],
  cube: ['LUT', 'application/octet-stream', 'text/plain'],
  pdf: ['DOCUMENT', 'application/pdf'],
  txt: ['DOCUMENT', 'text/plain'],
};
export const lutMaxBytes = 32 * 1024 * 1024;

export const assetFileAccept = Object.keys(fileTypes)
  .map((extension) => '.' + extension)
  .join(',');

export function classifyAssetFile(filename: string, mimeType = '') {
  const extension = /\.([a-z0-9]+)$/i.exec(filename)?.[1]?.toLowerCase();
  if (!extension || !Object.hasOwn(fileTypes, extension)) return undefined;
  const rule = fileTypes[extension];
  if (!rule) return undefined;
  const [type, canonical, ...aliases] = rule;
  if (mimeType && mimeType !== canonical && !aliases.includes(mimeType)) return undefined;
  return { type, mimeType: mimeType || canonical };
}

const objectSizeSchema = decimalIntegerSchema.pipe(
  z
    .string()
    .refine(
      (bytes) => BigInt(bytes) > 0n && BigInt(bytes) <= 20n * 1024n ** 3n,
      '文件大小必须在 1 字节至 20 GiB 之间',
    ),
);
const partNumberSchema = z.number().int().min(1).max(10000);
const ratingSchema = z.number().int().min(1).max(5);
export const uploadTicketInputSchema = z
  .object({
    filename: z.string().trim().min(1).max(512),
    mimeType: z.string().trim().min(1).max(128),
    sizeBytes: objectSizeSchema,
    checksum: sha256Schema,
    type: assetTypeSchema,
  })
  .strict();
export const dedupCheckInputSchema = z.object({ checksum: sha256Schema }).strict();
export const uploadedPartSchema = z
  .object({ partNumber: partNumberSchema, etag: z.string().min(1).max(128) })
  .strict();
export const uploadedPartsDtoSchema = z.object({ uploadedParts: z.array(uploadedPartSchema) });
export const uploadTicketDtoSchema = z.object({
  uploadId: idSchema,
  partSize: positiveIntSchema,
  uploadedParts: z.array(uploadedPartSchema),
  expireAt: isoDateTimeSchema,
  uploadUrls: z.array(z.object({ partNumber: partNumberSchema, url: z.string().url() })),
});
export const completeUploadInputSchema = z
  .object({
    parts: boundedArray(uploadedPartSchema, 10000, 1),
  })
  .strict()
  .refine(
    ({ parts }) => new Set(parts.map((part) => part.partNumber)).size === parts.length,
    '分片号不可重复',
  );
export const completeUploadDtoSchema = z.object({ assetId: idSchema, status: assetStatusSchema });
export const assetStatusDtoSchema = z.object({
  status: assetStatusSchema,
  progress: progressSchema,
  errorMessage: z.string().nullable(),
});
export const assetListQuerySchema = paginationQuerySchema
  .extend({
    type: assetTypeSchema.optional(),
    status: assetStatusSchema.optional(),
    projectId: idSchema.optional(),
    isPublic: queryBooleanSchema.optional(),
    tag: labelSchema.optional(),
    sortBy: z.enum(['createdAt', 'updatedAt', 'name', 'sizeBytes']).default('createdAt'),
  })
  .strict();
export const assetUpdateSchema = z
  .object({
    name: z.string().trim().min(1).max(255).optional(),
    rightsType: rightsTypeSchema.optional(),
    rightsHolder: z.string().max(128).nullable().optional(),
    rightsExpiresAt: isoDateTimeSchema.nullable().optional(),
    rightsScope: z.string().max(255).nullable().optional(),
    tags: boundedArray(labelSchema, 30).optional(),
    isPublic: z.boolean().optional(),
  })
  .strict();
export const assetDtoSchema = assetUpdateSchema
  .required()
  .extend({
    ...entityDtoFields,
    originalName: z.string(),
    type: assetTypeSchema,
    status: assetStatusSchema,
    mimeType: z.string(),
    sizeBytes: decimalIntegerSchema,
    checksum: sha256Schema,
    durationMs: nonNegativeIntSchema.nullable(),
    width: positiveIntSchema.nullable(),
    height: positiveIntSchema.nullable(),
    fps: z.number().positive().finite().nullable(),
    codec: z.string().nullable(),
    bitrate: nonNegativeIntSchema.nullable(),
    audioChannels: positiveIntSchema.nullable(),
    sampleRate: positiveIntSchema.nullable(),
    capturedAt: isoDateTimeSchema.nullable(),
    location: z.string().nullable(),
    departmentId: idSchema,
    uploadedById: idSchema,
    source: assetSourceSchema,
    provenance: visibleProvenanceSchema.extend({ params: z.record(z.unknown()) }).nullable(),
    generatedByJobId: idSchema.nullable(),
    proxyUrl: z.string().url().nullable(),
    thumbnailUrl: z.string().url().nullable(),
    posterUrl: z.string().url().nullable(),
    waveformUrl: z.string().url().nullable(),
    originalUrl: z.string().url().nullable().optional(),
  })
  .strip();
export const dedupCheckDtoSchema = z.discriminatedUnion('exists', [
  z.object({ exists: z.literal(false) }),
  z.object({ exists: z.literal(true), asset: assetDtoSchema }),
]);
export const assetsPageSchema = pageOf(assetDtoSchema);
export const assetIdsSchema = z.object({ assetIds: boundedArray(idSchema, 100, 1) }).strict();
export const addAssetTagsSchema = assetIdsSchema.extend({
  tags: boundedArray(labelSchema, 30, 1),
});
export const affectedAssetsSchema = z.object({ affected: nonNegativeIntSchema });

export const addProjectAssetsSchema = assetIdsSchema;
const selectionFields = {
  selection: selectionSchema,
  rating: ratingSchema.nullable(),
  bin: labelSchema.nullable(),
  note: z.string().max(512).nullable(),
};
export const batchUpdateAssetsSchema = z
  .object({
    items: boundedArray(
      z
        .object(selectionFields)
        .partial()
        .extend({ assetId: idSchema })
        .strict()
        .refine(
          ({ selection, rating, bin, note }) =>
            [selection, rating, bin, note].some((field) => field !== undefined),
          '至少提供一个分拣字段',
        ),
      500,
      1,
    )
      .refine(
        (items) => new Set(items.map((item) => item.assetId)).size === items.length,
        '素材不能重复',
      ),
  })
  .strict();
export const projectAssetDtoSchema = z.object({
  ...entityDtoFields,
  projectId: idSchema,
  assetId: idSchema,
  addedById: idSchema,
  ...selectionFields,
});
export const sortProgressDtoSchema = z.object({
  total: nonNegativeIntSchema,
  marked: nonNegativeIntSchema,
  picked: nonNegativeIntSchema,
  rejected: nonNegativeIntSchema,
});
export const projectAssetListQuerySchema = paginationQuerySchema
  .extend({
    selection: selectionSchema.optional(),
    bin: labelSchema.optional(),
    rating: z.coerce.number().pipe(ratingSchema).optional(),
    tag: labelSchema.optional(),
  })
  .strict();
export const projectAssetParamSchema = idParamSchema.extend({ assetId: idSchema });
export const projectAssetItemSchema = projectAssetDtoSchema.extend({
  asset: assetDtoSchema.pick({
    name: true,
    type: true,
    tags: true,
    durationMs: true,
    thumbnailUrl: true,
  }),
});
export const projectAssetsPageSchema = pageOf(projectAssetItemSchema);
export const projectAssetPreviewSchema = assetDtoSchema.pick({ proxyUrl: true, posterUrl: true });
export const projectBinsSchema = z.array(z.object({ bin: labelSchema, count: positiveIntSchema }));
export const editorAssetSchema = assetDtoSchema
  .pick({
    id: true,
    name: true,
    type: true,
    tags: true,
    width: true,
    height: true,
    durationMs: true,
    proxyUrl: true,
    thumbnailUrl: true,
    waveformUrl: true,
    audioChannels: true,
  })
  .extend({ bin: labelSchema.nullable() });
export const editorAssetsPageSchema = pageOf(editorAssetSchema);
export const editorAssetsQuerySchema = projectAssetListQuerySchema.extend({
  ids: z
    .string()
    .max(3700)
    .transform((value) => value.split(','))
    .pipe(z.array(idSchema).max(100))
    .optional(),
  type: assetTypeSchema.optional(),
});
export type EditorAsset = z.infer<typeof editorAssetSchema>;
export type EditorAssetsQuery = z.input<typeof editorAssetsQuerySchema>;
export type EditorAssetsFilter = z.output<typeof editorAssetsQuerySchema>;
export type AssetDto = z.infer<typeof assetDtoSchema>;
export type UploadTicketInput = z.infer<typeof uploadTicketInputSchema>;
export type UploadTicketDto = z.infer<typeof uploadTicketDtoSchema>;
export type UploadedPart = z.infer<typeof uploadedPartSchema>;
export type AssetStatusDto = z.infer<typeof assetStatusDtoSchema>;
export type AssetListQuery = z.output<typeof assetListQuerySchema>;
export type AssetUpdate = z.infer<typeof assetUpdateSchema>;
export type ProjectAssetDto = z.infer<typeof projectAssetDtoSchema>;
export type ProjectAssetItem = z.infer<typeof projectAssetItemSchema>;
export type ProjectAssetListQuery = z.output<typeof projectAssetListQuerySchema>;
export type ProjectAssetPatch = z.infer<typeof batchUpdateAssetsSchema>['items'][number];
