import { z } from 'zod';

import {
  boundedArray,
  boundedJsonObjectSchema,
  decimalIntegerSchema,
  entityDtoFields,
  idSchema,
  isoDateSchema,
  isoDateTimeSchema,
  nonNegativeIntSchema,
  paginationQuerySchema,
  positiveIntSchema,
  progressSchema,
} from '../common/scalars.js';
import {
  approvalNodeStatusSchema,
  approvalStatusSchema,
  approvalTypeSchema,
  commentStatusSchema,
  gradeScopeSchema,
  mediaJobStatusSchema,
  mediaJobTargetSchema,
  mediaJobTypeSchema,
  productionStageSchema,
  projectStatusSchema,
  projectTypeSchema,
  returnableStageSchema,
  versionStatusSchema,
} from '../domain-enums.js';
import { subtitleStyleValueSchema, timelineSchema } from './editor.js';
import { pageOf } from './identity.js';

const projectFields = z
  .object({
    name: z.string().trim().min(1).max(255),
    type: projectTypeSchema,
    departmentId: idSchema,
    ownerId: idSchema,
    description: z.string().max(5000).nullable().optional(),
    startDate: isoDateSchema.nullable().optional(),
    dueDate: isoDateSchema.nullable().optional(),
    budgetCents: decimalIntegerSchema.nullable().optional(),
    coverAssetId: idSchema.nullable().optional(),
  })
  .strict();
function validProjectDates({
  startDate,
  dueDate,
}: {
  startDate?: string | null;
  dueDate?: string | null;
}) {
  return !startDate || !dueDate || startDate <= dueDate;
}
export const projectCreateSchema = projectFields.refine(validProjectDates, {
  path: ['dueDate'],
  message: '结束日期不能早于开始日期',
});
export const projectUpdateSchema = projectFields
  .partial()
  .refine(validProjectDates, { path: ['dueDate'], message: '结束日期不能早于开始日期' });
export const projectDtoSchema = projectFields
  .required()
  .extend({
    ...entityDtoFields,
    code: z.string(),
    status: projectStatusSchema,
  })
  .strip();
export const projectListQuerySchema = paginationQuerySchema
  .extend({
    type: projectTypeSchema.optional(),
    status: projectStatusSchema.optional(),
    ownerId: idSchema.optional(),
    sortBy: z.enum(['createdAt', 'updatedAt', 'name', 'dueDate']).default('createdAt'),
  })
  .strict();
export const projectsPageSchema = pageOf(projectDtoSchema);
export type ProjectCreate = z.infer<typeof projectCreateSchema>;
export type ProjectListQuery = z.output<typeof projectListQuerySchema>;
export const projectTransitionSchema = z.object({ toStatus: projectStatusSchema }).strict();
export const projectTransitions = {
  PLANNING: ['PRODUCING', 'ARCHIVED'],
  PRODUCING: ['REVIEWING', 'PLANNING', 'ARCHIVED'],
  REVIEWING: ['APPROVED', 'PRODUCING', 'ARCHIVED'],
  APPROVED: ['PUBLISHED', 'REVIEWING', 'ARCHIVED'],
  PUBLISHED: ['ARCHIVED'],
  ARCHIVED: [],
} as const satisfies Record<
  z.infer<typeof projectStatusSchema>,
  readonly z.infer<typeof projectStatusSchema>[]
>;

export const createVersionSchema = z.object({ title: z.string().trim().min(1).max(255) }).strict();
export const versionDtoSchema = createVersionSchema
  .extend({
    ...entityDtoFields,
    projectId: idSchema,
    versionNo: positiveIntSchema,
    productionStage: productionStageSchema,
    status: versionStatusSchema,
    timeline: timelineSchema,
    gradeDirty: z.boolean(),
    lockedAt: isoDateTimeSchema.nullable(),
    lockedById: idSchema.nullable(),
    approvedAt: isoDateTimeSchema.nullable(),
    gradedPreviewUrl: z.string().url().nullable(),
    createdById: idSchema,
  })
  .strip();
export const versionListSchema = z.array(
  versionDtoSchema.pick({
    id: true,
    projectId: true,
    versionNo: true,
    status: true,
    title: true,
    updatedAt: true,
    productionStage: true,
  }),
);
export const advanceStageInputSchema = z
  .object({ toStage: productionStageSchema, useUngradedPreview: z.boolean().optional() })
  .strict();
export const stageChecksQuerySchema = z.object({ ungraded: z.enum(['true', 'false']).optional() });
export const stageChecksDtoSchema = z.object({
  canAdvance: z.boolean(),
  nextStage: productionStageSchema.nullable(),
  blockers: z.array(z.string()),
});
export const versionNextStage = {
  SORTING: 'ROUGH_CUT',
  ROUGH_CUT: 'COLORING',
  COLORING: 'INTERNAL_REVIEW',
  INTERNAL_REVIEW: 'APPROVING',
  APPROVING: 'APPROVED',
  APPROVED: 'PUBLISHED',
  PUBLISHED: null,
} as const satisfies Record<
  z.infer<typeof productionStageSchema>,
  z.infer<typeof productionStageSchema> | null
>;

const signedUnit = z.number().min(-1).max(1);
const colorWheelSchema = z.object({ hue: signedUnit, sat: signedUnit, light: signedUnit }).strict();
const colorGradeFields = z
  .object({
    scope: gradeScopeSchema,
    clipRef: z.string().min(1).max(64).nullable().optional(),
    order: nonNegativeIntSchema.max(2147483647),
    exposure: z.number().min(-3).max(3),
    contrast: signedUnit,
    saturation: z.number().min(0).max(3),
    brightness: signedUnit,
    temperature: signedUnit,
    tint: signedUnit,
    shadows: colorWheelSchema,
    midtones: colorWheelSchema,
    highlights: colorWheelSchema,
    lutAssetId: idSchema.nullable().optional(),
    lutIntensity: z.number().min(0).max(1),
  })
  .strict();
export const colorGradeInputSchema = colorGradeFields.refine(
  ({ scope, clipRef }) => (scope === 'CLIP' ? !!clipRef : !clipRef),
  { path: ['clipRef'], message: '仅片段调色须指定具体片段' },
);
export const colorGradeDtoSchema = colorGradeFields
  .extend({ ...entityDtoFields, versionId: idSchema })
  .strip();
export const maxColorGradeLayers = 2000;
export const saveColorGradesSchema = z
  .object({
    grades: boundedArray(colorGradeInputSchema, maxColorGradeLayers),
    updatedAt: isoDateTimeSchema,
  })
  .strict();
export const colorGradesDtoSchema = z.object({
  grades: z.array(colorGradeInputSchema),
  updatedAt: isoDateTimeSchema,
});
export const lutQuerySchema = z.object({ keyword: z.string().trim().max(120).optional() });
export const lutListDtoSchema = z.array(z.object({ id: idSchema, name: z.string() }));
export const neutralColorGrade = {
  scope: 'GLOBAL',
  clipRef: null,
  order: 0,
  exposure: 0,
  contrast: 0,
  saturation: 1,
  brightness: 0,
  temperature: 0,
  tint: 0,
  shadows: { hue: 0, sat: 0, light: 0 },
  midtones: { hue: 0, sat: 0, light: 0 },
  highlights: { hue: 0, sat: 0, light: 0 },
  lutAssetId: null,
  lutIntensity: 1,
} as const satisfies ColorGrade;
export const gradePreviewDtoSchema = z.object({
  url: z.string().url().nullable(),
  gradeDirty: z.boolean(),
  updatedAt: isoDateTimeSchema,
});
export const subtitleStyleDtoSchema = z.object({
  ...entityDtoFields,
  name: z.string().min(1).max(128),
  style: subtitleStyleValueSchema,
});

const commentTextSchema = z.string().trim().min(1).max(4000);
export const createCommentSchema = z
  .object({
    timecodeMs: nonNegativeIntSchema.nullable().optional(),
    clipRef: z.string().min(1).max(64).nullable().optional(),
    body: commentTextSchema,
  })
  .strict();
export const resolveCommentSchema = z
  .object({
    action: z.enum(['RESOLVED', 'REJECTED']),
    reply: commentTextSchema,
  })
  .strict();
export const reviewCommentDtoSchema = createCommentSchema
  .required()
  .extend({
    ...entityDtoFields,
    versionId: idSchema,
    frameUrl: z.string().url().nullable(),
    frameStatus: mediaJobStatusSchema.nullable(),
    status: commentStatusSchema,
    reply: z.string().nullable(),
    resolvedAt: isoDateTimeSchema.nullable(),
    resolvedById: idSchema.nullable(),
    createdById: idSchema,
  })
  .strip();

export const approvalTemplateNodeSchema = z
  .object({
    order: positiveIntSchema,
    name: z.string().min(1).max(128),
    type: approvalTypeSchema,
    roleIds: boundedArray(idSchema, 20, 1),
  })
  .strict();
export const approvalTemplateInputSchema = z
  .object({
    name: z.string().trim().min(1).max(128),
    nodes: boundedArray(approvalTemplateNodeSchema, 20, 1),
    active: z.boolean().optional(),
  })
  .strict();
export const approvalTemplateDtoSchema = approvalTemplateInputSchema
  .required()
  .extend(entityDtoFields);
export const submitApprovalSchema = z.object({ templateId: idSchema }).strict();
export const approveNodeSchema = z
  .object({ comment: z.string().trim().max(4000).optional() })
  .strict();
export const rejectNodeSchema = z
  .object({ returnToStage: returnableStageSchema, comment: commentTextSchema })
  .strict();
export const approvalNodeDtoSchema = z.object({
  id: idSchema,
  order: positiveIntSchema,
  name: z.string(),
  type: approvalTypeSchema,
  status: approvalNodeStatusSchema,
  approverId: idSchema.nullable(),
  actedAt: isoDateTimeSchema.nullable(),
  returnToStage: returnableStageSchema.nullable(),
  comment: z.string().nullable(),
  assignees: z.array(
    z.object({
      approverId: idSchema,
      displayName: z.string(),
      decision: z.enum(['APPROVED', 'REJECTED']).nullable(),
      actedAt: isoDateTimeSchema.nullable(),
      comment: z.string().nullable(),
    }),
  ),
});
export const approvalInstanceDtoSchema = z.object({
  ...entityDtoFields,
  projectId: idSchema,
  versionId: idSchema,
  templateId: idSchema,
  status: approvalStatusSchema,
  currentOrder: positiveIntSchema,
  submittedById: idSchema,
  submittedAt: isoDateTimeSchema,
  finishedAt: isoDateTimeSchema.nullable(),
  nodes: z.array(approvalNodeDtoSchema),
});
export const reviewCommentsQuerySchema = z.object({ status: commentStatusSchema.optional() });
export const reviewPlaybackSchema = z.object({
  durationMs: nonNegativeIntSchema,
  mode: z.enum(['graded', 'ungraded']).nullable(),
  mp4Url: z.string().url().nullable(),
  hlsPath: z.string().startsWith('/api/').nullable(),
});
export const approvalRolesSchema = z.array(
  z.object({ id: idSchema, code: z.string(), name: z.string() }),
);
export const mediaJobDtoSchema = z.object({
  ...entityDtoFields,
  type: mediaJobTypeSchema,
  status: mediaJobStatusSchema,
  targetType: mediaJobTargetSchema,
  targetId: idSchema,
  progress: progressSchema,
  attempt: nonNegativeIntSchema,
  params: boundedJsonObjectSchema,
  errorMessage: z.string().nullable(),
  startedAt: isoDateTimeSchema.nullable(),
  finishedAt: isoDateTimeSchema.nullable(),
});
export const mediaJobListQuerySchema = paginationQuerySchema
  .extend({
    type: mediaJobTypeSchema.optional(),
    status: mediaJobStatusSchema.optional(),
  })
  .strict();
export type ProjectDto = z.infer<typeof projectDtoSchema>;
export type VersionDto = z.infer<typeof versionDtoSchema>;
export type ColorGrade = z.infer<typeof colorGradeInputSchema>;
export type ColorGradesDto = z.infer<typeof colorGradesDtoSchema>;
export type SaveColorGrades = z.infer<typeof saveColorGradesSchema>;
export type ReviewCommentDto = z.infer<typeof reviewCommentDtoSchema>;
export type ApprovalInstanceDto = z.infer<typeof approvalInstanceDtoSchema>;
export type ApprovalTemplateInput = z.infer<typeof approvalTemplateInputSchema>;
export type CreateReviewComment = z.infer<typeof createCommentSchema>;
export type ResolveReviewComment = z.infer<typeof resolveCommentSchema>;
export type ReturnableStage = z.infer<typeof returnableStageSchema>;
export type Stage = z.infer<typeof productionStageSchema>;
export type MediaJobDto = z.infer<typeof mediaJobDtoSchema>;
