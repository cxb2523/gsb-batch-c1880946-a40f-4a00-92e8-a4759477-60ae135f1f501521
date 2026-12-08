import { z } from 'zod';

export const userStatusSchema = z.enum(['ACTIVE', 'DISABLED', 'LOCKED']);

export const assetTypeSchema = z.enum(['VIDEO', 'AUDIO', 'IMAGE', 'SUBTITLE', 'LUT', 'DOCUMENT']);

export const assetStatusSchema = z.enum([
  'UPLOADING',
  'UPLOADED',
  'SCANNING',
  'PROCESSING',
  'READY',
  'FAILED',
  'QUARANTINED',
]);

export const assetSourceSchema = z.enum(['UPLOAD', 'GENERATED', 'AI_GENERATED']);

export const rightsTypeSchema = z.enum(['OWNED', 'LICENSED', 'PUBLIC', 'UNKNOWN']);

export const uploadTicketStateSchema = z.enum(['OPEN', 'COMPLETED', 'ABORTED']);

export const selectionSchema = z.enum(['UNMARKED', 'PICKED', 'REJECTED']);

export const projectTypeSchema = z.enum([
  'BRAND_VIDEO',
  'EVENT',
  'PRODUCT',
  'SOCIAL',
  'TRAINING',
  'OTHER',
]);

export const projectStatusSchema = z.enum([
  'PLANNING',
  'PRODUCING',
  'REVIEWING',
  'APPROVED',
  'PUBLISHED',
  'ARCHIVED',
]);

export const productionStageSchema = z.enum([
  'SORTING',
  'ROUGH_CUT',
  'COLORING',
  'INTERNAL_REVIEW',
  'APPROVING',
  'APPROVED',
  'PUBLISHED',
]);

export const versionStatusSchema = z.enum(['IN_PROGRESS', 'APPROVED', 'PUBLISHED', 'ARCHIVED']);

export const gradeScopeSchema = z.enum(['GLOBAL', 'CLIP']);

export const mediaJobTypeSchema = z.enum([
  'PROXY_TRANSCODE',
  'THUMBNAIL',
  'AUDIO_ANALYZE',
  'ROUGH_PREVIEW',
  'GRADED_PROXY',
  'REVIEW_FRAME',
  'MASTER_EXPORT',
  'PLATFORM_EXPORT',
  'PLATFORM_UPLOAD',
]);

export const mediaJobStatusSchema = z.enum([
  'QUEUED',
  'RUNNING',
  'SUCCEEDED',
  'FAILED',
  'CANCELED',
]);

export const mediaJobTargetSchema = z.enum(['ASSET', 'VERSION', 'REVIEW_COMMENT', 'PUBLISH_TASK']);

export const commentStatusSchema = z.enum(['OPEN', 'RESOLVED', 'REJECTED']);

export const approvalTypeSchema = z.enum(['ANY', 'ALL']);

export const approvalStatusSchema = z.enum(['PENDING', 'APPROVED', 'REJECTED', 'CANCELED']);

export const approvalNodeStatusSchema = z.enum(['PENDING', 'APPROVED', 'REJECTED', 'SKIPPED']);

export const approvalDecisionSchema = z.enum(['APPROVED', 'REJECTED']);

export const returnableStageSchema = z.enum(['SORTING', 'ROUGH_CUT', 'COLORING']);

export const platformCodeSchema = z.enum([
  'DOUYIN',
  'KUAISHOU',
  'CHANNELS',
  'BILIBILI',
  'XIAOHONGSHU',
  'YOUTUBE',
]);

export const platformAccountStatusSchema = z.enum(['ACTIVE', 'EXPIRED', 'INVALID', 'DISABLED']);

export const publishTaskStatusSchema = z.enum([
  'PENDING_EXPORT',
  'EXPORTING',
  'EXPORTED',
  'PUBLISHING',
  'PUBLISHED',
  'FAILED',
  'CANCELED',
]);

export const masterSpecKindSchema = z.enum(['MASTER', 'PLATFORM']);

export const masterRenderStatusSchema = z.enum([
  'PENDING',
  'RENDERING',
  'READY',
  'FAILED',
  'SUPERSEDED',
]);

export const aiEngineKindSchema = z.enum(['LOCAL_COMFY', 'VENDOR_API']);

export const aiEngineStateSchema = z.enum(['ONLINE', 'DEGRADED', 'OFFLINE', 'DISABLED']);

export const aiJobStateSchema = z.enum([
  'QUEUED',
  'SUBMITTED',
  'RUNNING',
  'SUCCEEDED',
  'FAILED',
  'CANCELED',
]);

export const aiJobPrioritySchema = z.enum(['LOW', 'NORMAL', 'HIGH']);

export const aiMediaKindSchema = z.enum(['VIDEO', 'IMAGE', 'AUDIO', 'FILE']);

export const aiWorkflowVisibilitySchema = z.enum(['PUBLIC', 'DEPARTMENT', 'PRIVATE']);
