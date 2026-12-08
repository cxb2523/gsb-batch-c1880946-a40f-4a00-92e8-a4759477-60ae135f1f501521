-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "AIEngineKind" AS ENUM ('LOCAL_COMFY', 'VENDOR_API');

-- CreateEnum
CREATE TYPE "AIEngineState" AS ENUM ('ONLINE', 'DEGRADED', 'OFFLINE', 'DISABLED');

-- CreateEnum
CREATE TYPE "AIJobState" AS ENUM ('QUEUED', 'SUBMITTED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELED');

-- CreateEnum
CREATE TYPE "AIJobPriority" AS ENUM ('LOW', 'NORMAL', 'HIGH');

-- CreateEnum
CREATE TYPE "AIMediaKind" AS ENUM ('VIDEO', 'IMAGE', 'AUDIO', 'FILE');

-- CreateEnum
CREATE TYPE "AIWorkflowVisibility" AS ENUM ('PUBLIC', 'DEPARTMENT', 'PRIVATE');

-- CreateEnum
CREATE TYPE "UserStatus" AS ENUM ('ACTIVE', 'DISABLED', 'LOCKED');

-- CreateEnum
CREATE TYPE "AssetType" AS ENUM ('VIDEO', 'AUDIO', 'IMAGE', 'SUBTITLE', 'LUT', 'DOCUMENT');

-- CreateEnum
CREATE TYPE "AssetStatus" AS ENUM ('UPLOADING', 'UPLOADED', 'SCANNING', 'PROCESSING', 'READY', 'FAILED', 'QUARANTINED');

-- CreateEnum
CREATE TYPE "AssetSource" AS ENUM ('UPLOAD', 'GENERATED', 'AI_GENERATED');

-- CreateEnum
CREATE TYPE "RightsType" AS ENUM ('OWNED', 'LICENSED', 'PUBLIC', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "UploadTicketState" AS ENUM ('OPEN', 'COMPLETED', 'ABORTED');

-- CreateEnum
CREATE TYPE "Selection" AS ENUM ('UNMARKED', 'PICKED', 'REJECTED');

-- CreateEnum
CREATE TYPE "ProjectType" AS ENUM ('BRAND_VIDEO', 'EVENT', 'PRODUCT', 'SOCIAL', 'TRAINING', 'OTHER');

-- CreateEnum
CREATE TYPE "ProjectStatus" AS ENUM ('PLANNING', 'PRODUCING', 'REVIEWING', 'APPROVED', 'PUBLISHED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "ProductionStage" AS ENUM ('SORTING', 'ROUGH_CUT', 'COLORING', 'INTERNAL_REVIEW', 'APPROVING', 'APPROVED', 'PUBLISHED');

-- CreateEnum
CREATE TYPE "VersionStatus" AS ENUM ('IN_PROGRESS', 'APPROVED', 'PUBLISHED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "GradeScope" AS ENUM ('GLOBAL', 'CLIP');

-- CreateEnum
CREATE TYPE "MediaJobType" AS ENUM ('PROXY_TRANSCODE', 'THUMBNAIL', 'AUDIO_ANALYZE', 'ROUGH_PREVIEW', 'GRADED_PROXY', 'REVIEW_FRAME', 'MASTER_EXPORT', 'PLATFORM_EXPORT', 'PLATFORM_UPLOAD');

-- CreateEnum
CREATE TYPE "MediaJobStatus" AS ENUM ('QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELED');

-- CreateEnum
CREATE TYPE "MediaJobTarget" AS ENUM ('ASSET', 'VERSION', 'REVIEW_COMMENT', 'PUBLISH_TASK');

-- CreateEnum
CREATE TYPE "PlatformCode" AS ENUM ('DOUYIN', 'KUAISHOU', 'CHANNELS', 'BILIBILI', 'XIAOHONGSHU', 'YOUTUBE');

-- CreateEnum
CREATE TYPE "PlatformAccountStatus" AS ENUM ('ACTIVE', 'EXPIRED', 'INVALID', 'DISABLED');

-- CreateEnum
CREATE TYPE "PublishTaskStatus" AS ENUM ('PENDING_EXPORT', 'EXPORTING', 'EXPORTED', 'PUBLISHING', 'PUBLISHED', 'FAILED', 'CANCELED');

-- CreateEnum
CREATE TYPE "MasterSpecKind" AS ENUM ('MASTER', 'PLATFORM');

-- CreateEnum
CREATE TYPE "MasterRenderStatus" AS ENUM ('PENDING', 'RENDERING', 'READY', 'FAILED', 'SUPERSEDED');

-- CreateEnum
CREATE TYPE "CommentStatus" AS ENUM ('OPEN', 'RESOLVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "ApprovalType" AS ENUM ('ANY', 'ALL');

-- CreateEnum
CREATE TYPE "ApprovalStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELED');

-- CreateEnum
CREATE TYPE "ApprovalNodeStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'SKIPPED');

-- CreateEnum
CREATE TYPE "ApprovalDecision" AS ENUM ('APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "ReturnableStage" AS ENUM ('SORTING', 'ROUGH_CUT', 'COLORING');

-- CreateTable
CREATE TABLE "ai_providers" (
    "id" UUID NOT NULL,
    "name" VARCHAR(64) NOT NULL,
    "kind" "AIEngineKind" NOT NULL,
    "engine_id" VARCHAR(64) NOT NULL,
    "base_url" VARCHAR(512) NOT NULL,
    "credentials" TEXT,
    "capabilities" JSONB,
    "state" "AIEngineState" NOT NULL DEFAULT 'OFFLINE',
    "last_probed_at" TIMESTAMPTZ(3),
    "last_error" TEXT,
    "gpu_info" JSONB,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "ai_providers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_models" (
    "id" UUID NOT NULL,
    "name" VARCHAR(128) NOT NULL,
    "category" VARCHAR(32) NOT NULL,
    "filename" VARCHAR(255),
    "vendor_model_id" VARCHAR(128),
    "source" VARCHAR(64) NOT NULL,
    "license" VARCHAR(128),
    "license_url" VARCHAR(512),
    "size_bytes" BIGINT,
    "commercial_use" BOOLEAN NOT NULL DEFAULT false,
    "provider_id" UUID,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "ai_models_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_workflows" (
    "id" UUID NOT NULL,
    "name" VARCHAR(128) NOT NULL,
    "description" TEXT,
    "kind" "AIEngineKind" NOT NULL,
    "graph_json" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "params_template" JSONB,
    "output_kind" "AIMediaKind" NOT NULL DEFAULT 'VIDEO',
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "visibility" "AIWorkflowVisibility" NOT NULL DEFAULT 'DEPARTMENT',
    "department_id" UUID,
    "created_by_id" UUID NOT NULL,
    "is_builtin" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "ai_workflows_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_workflow_revisions" (
    "id" UUID NOT NULL,
    "workflow_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "graph_json" JSONB NOT NULL,
    "params_template" JSONB,
    "note" VARCHAR(255),
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_workflow_revisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_generation_jobs" (
    "id" UUID NOT NULL,
    "workflow_id" UUID NOT NULL,
    "workflow_version" INTEGER NOT NULL,
    "kind" "AIEngineKind" NOT NULL,
    "provider_id" UUID,
    "external_id" VARCHAR(128),
    "state" "AIJobState" NOT NULL DEFAULT 'QUEUED',
    "priority" "AIJobPriority" NOT NULL DEFAULT 'NORMAL',
    "request_json" JSONB NOT NULL,
    "params_json" JSONB NOT NULL,
    "progress" INTEGER NOT NULL DEFAULT 0,
    "attempt" INTEGER NOT NULL DEFAULT 0,
    "error_message" TEXT,
    "cancel_requested" BOOLEAN NOT NULL DEFAULT false,
    "worker_id" UUID,
    "queued_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMPTZ(3),
    "finished_at" TIMESTAMPTZ(3),
    "created_by_id" UUID NOT NULL,
    "department_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ai_generation_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_generation_outputs" (
    "id" UUID NOT NULL,
    "job_id" UUID NOT NULL,
    "media_kind" "AIMediaKind" NOT NULL,
    "source_ref" JSONB NOT NULL,
    "asset_id" UUID,
    "ingested" BOOLEAN NOT NULL DEFAULT false,
    "ingested_at" TIMESTAMPTZ(3),
    "filename" VARCHAR(255) NOT NULL,
    "size_bytes" BIGINT,
    "provenance" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ai_generation_outputs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_workers" (
    "id" UUID NOT NULL,
    "name" VARCHAR(64) NOT NULL,
    "provider_id" UUID NOT NULL,
    "concurrency" INTEGER NOT NULL DEFAULT 1,
    "running_jobs" INTEGER NOT NULL DEFAULT 0,
    "state" "AIEngineState" NOT NULL DEFAULT 'OFFLINE',
    "gpu_info" JSONB,
    "last_seen_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ai_workers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "username" VARCHAR(64) NOT NULL,
    "email" VARCHAR(255),
    "display_name" VARCHAR(64) NOT NULL,
    "password_hash" VARCHAR(255) NOT NULL,
    "status" "UserStatus" NOT NULL DEFAULT 'ACTIVE',
    "department_id" UUID NOT NULL,
    "last_login_at" TIMESTAMPTZ(3),
    "deleted_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "departments" (
    "id" UUID NOT NULL,
    "code" VARCHAR(64) NOT NULL,
    "name" VARCHAR(128) NOT NULL,
    "parent_id" UUID,
    "path" TEXT COLLATE "C" NOT NULL,
    "level" INTEGER NOT NULL,
    "order" INTEGER NOT NULL DEFAULT 0,
    "leader_id" UUID,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "departments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "roles" (
    "id" UUID NOT NULL,
    "code" VARCHAR(64) NOT NULL,
    "name" VARCHAR(64) NOT NULL,
    "description" VARCHAR(255),
    "is_builtin" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "roles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "permissions" (
    "id" UUID NOT NULL,
    "code" VARCHAR(80) NOT NULL,
    "description" VARCHAR(255),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "permissions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_roles" (
    "user_id" UUID NOT NULL,
    "role_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "user_roles_pkey" PRIMARY KEY ("user_id","role_id")
);

-- CreateTable
CREATE TABLE "role_permissions" (
    "role_id" UUID NOT NULL,
    "permission_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "role_permissions_pkey" PRIMARY KEY ("role_id","permission_id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" UUID NOT NULL,
    "actor_id" UUID,
    "action" VARCHAR(80) NOT NULL,
    "target_type" VARCHAR(64) NOT NULL,
    "target_id" UUID,
    "before" JSONB,
    "after" JSONB,
    "ip" VARCHAR(64),
    "user_agent" TEXT,
    "request_id" VARCHAR(128),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assets" (
    "id" UUID NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "type" "AssetType" NOT NULL,
    "status" "AssetStatus" NOT NULL DEFAULT 'UPLOADING',
    "storage_key" VARCHAR(512) NOT NULL,
    "original_name" VARCHAR(512) NOT NULL,
    "mime_type" VARCHAR(128) NOT NULL,
    "size_bytes" BIGINT NOT NULL,
    "checksum" CHAR(64) NOT NULL,
    "duration_ms" INTEGER,
    "width" INTEGER,
    "height" INTEGER,
    "fps" DOUBLE PRECISION,
    "codec" VARCHAR(64),
    "bitrate" INTEGER,
    "audio_channels" INTEGER,
    "sample_rate" INTEGER,
    "proxy_key" VARCHAR(512),
    "thumbnail_key" VARCHAR(512),
    "poster_key" VARCHAR(512),
    "waveform_key" VARCHAR(512),
    "rights_type" "RightsType" NOT NULL DEFAULT 'UNKNOWN',
    "rights_holder" VARCHAR(128),
    "rights_expires_at" TIMESTAMPTZ(3),
    "rights_scope" VARCHAR(255),
    "captured_at" TIMESTAMPTZ(3),
    "location" VARCHAR(128),
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "is_public" BOOLEAN NOT NULL DEFAULT false,
    "source" "AssetSource" NOT NULL DEFAULT 'UPLOAD',
    "provenance" JSONB,
    "generated_by_job_id" UUID,
    "uploaded_by_id" UUID NOT NULL,
    "department_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "assets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "upload_tickets" (
    "id" UUID NOT NULL,
    "storage_upload_id" TEXT NOT NULL,
    "storage_key" VARCHAR(512) NOT NULL,
    "original_name" VARCHAR(512) NOT NULL,
    "mime_type" VARCHAR(128) NOT NULL,
    "checksum" CHAR(64) NOT NULL,
    "size_bytes" BIGINT NOT NULL,
    "part_size" INTEGER NOT NULL,
    "type" "AssetType" NOT NULL,
    "status" "UploadTicketState" NOT NULL DEFAULT 'OPEN',
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "asset_id" UUID,
    "uploaded_by_id" UUID NOT NULL,
    "department_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "upload_tickets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "projects" (
    "id" UUID NOT NULL,
    "code" VARCHAR(64) NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "type" "ProjectType" NOT NULL,
    "status" "ProjectStatus" NOT NULL DEFAULT 'PLANNING',
    "description" VARCHAR(5000),
    "owner_id" UUID NOT NULL,
    "department_id" UUID NOT NULL,
    "start_date" DATE,
    "due_date" DATE,
    "budget_cents" BIGINT,
    "cover_asset_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "projects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_assets" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "asset_id" UUID NOT NULL,
    "selection" "Selection" NOT NULL DEFAULT 'UNMARKED',
    "rating" INTEGER,
    "bin" VARCHAR(64),
    "note" VARCHAR(512),
    "added_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "project_assets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "video_versions" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "version_no" INTEGER NOT NULL,
    "production_stage" "ProductionStage" NOT NULL DEFAULT 'SORTING',
    "status" "VersionStatus" NOT NULL DEFAULT 'IN_PROGRESS',
    "title" VARCHAR(255) NOT NULL,
    "cut_list" JSONB NOT NULL,
    "master_key" VARCHAR(512),
    "master_duration_ms" INTEGER,
    "master_width" INTEGER,
    "master_height" INTEGER,
    "graded_proxy_key" VARCHAR(512),
    "grade_dirty" BOOLEAN NOT NULL DEFAULT false,
    "locked_at" TIMESTAMPTZ(3),
    "locked_by_id" UUID,
    "approved_at" TIMESTAMPTZ(3),
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "video_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "version_snapshots" (
    "id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "timeline" JSONB NOT NULL,
    "label" VARCHAR(128),
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "version_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "version_edit_locks" (
    "version_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "acquired_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "heartbeat_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "version_edit_locks_pkey" PRIMARY KEY ("version_id")
);

-- CreateTable
CREATE TABLE "color_grades" (
    "id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "scope" "GradeScope" NOT NULL,
    "clip_ref" VARCHAR(64),
    "order" INTEGER NOT NULL DEFAULT 0,
    "exposure" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "contrast" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "saturation" DOUBLE PRECISION NOT NULL DEFAULT 1,
    "brightness" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "temperature" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "tint" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "shadows_hue" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "shadows_sat" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "shadows_light" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "midtones_hue" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "midtones_sat" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "midtones_light" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "highlights_hue" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "highlights_sat" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "highlights_light" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "lut_asset_id" UUID,
    "lut_intensity" DOUBLE PRECISION NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "color_grades_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audio_envelopes" (
    "id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "track_id" VARCHAR(128) NOT NULL,
    "clip_ref" VARCHAR(64),
    "points" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "audio_envelopes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "subtitle_styles" (
    "id" UUID NOT NULL,
    "name" VARCHAR(128) NOT NULL,
    "style" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "subtitle_styles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "media_jobs" (
    "id" UUID NOT NULL,
    "type" "MediaJobType" NOT NULL,
    "status" "MediaJobStatus" NOT NULL DEFAULT 'QUEUED',
    "target_type" "MediaJobTarget" NOT NULL,
    "target_id" UUID NOT NULL,
    "params" JSONB NOT NULL,
    "progress" INTEGER NOT NULL DEFAULT 0,
    "attempt" INTEGER NOT NULL DEFAULT 0,
    "error_message" TEXT,
    "worker_id" VARCHAR(64),
    "idempotency_key" VARCHAR(128),
    "run_after" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMPTZ(3),
    "finished_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "media_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_accounts" (
    "id" UUID NOT NULL,
    "platform" "PlatformCode" NOT NULL,
    "display_name" VARCHAR(128) NOT NULL,
    "external_user_id" VARCHAR(128),
    "status" "PlatformAccountStatus" NOT NULL DEFAULT 'INVALID',
    "access_token_enc" TEXT,
    "refresh_token_enc" TEXT,
    "token_expires_at" TIMESTAMPTZ(3),
    "scopes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "last_sync_at" TIMESTAMPTZ(3),
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "platform_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_presets" (
    "id" UUID NOT NULL,
    "code" "PlatformCode" NOT NULL,
    "display_name" VARCHAR(64) NOT NULL,
    "max_duration_ms" INTEGER,
    "max_size_bytes" BIGINT,
    "aspect_ratios" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "video_codec" VARCHAR(32) NOT NULL,
    "audio_codec" VARCHAR(32) NOT NULL,
    "video_bitrate" INTEGER NOT NULL,
    "audio_bitrate" INTEGER NOT NULL,
    "container" VARCHAR(32) NOT NULL DEFAULT 'mp4',
    "title_max_len" INTEGER NOT NULL,
    "desc_max_len" INTEGER NOT NULL,
    "tag_max_count" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "platform_presets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "publish_tasks" (
    "id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "platform" "PlatformCode" NOT NULL,
    "account_id" UUID NOT NULL,
    "aspect_ratio" VARCHAR(16) NOT NULL,
    "title" VARCHAR(255) NOT NULL,
    "description" TEXT,
    "cover_asset_id" UUID,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "topic_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "scheduled_at" TIMESTAMPTZ(3),
    "status" "PublishTaskStatus" NOT NULL DEFAULT 'PENDING_EXPORT',
    "master_render_id" UUID,
    "export_key" VARCHAR(512),
    "platform_task_id" VARCHAR(255),
    "publish_url" TEXT,
    "published_at" TIMESTAMPTZ(3),
    "error_code" VARCHAR(80),
    "error_message" TEXT,
    "retry_count" INTEGER NOT NULL DEFAULT 0,
    "idempotency_key" VARCHAR(128) NOT NULL,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "publish_tasks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "master_specs" (
    "id" UUID NOT NULL,
    "code" VARCHAR(64) NOT NULL,
    "display_name" VARCHAR(64) NOT NULL,
    "kind" "MasterSpecKind" NOT NULL DEFAULT 'MASTER',
    "aspect_ratio" VARCHAR(16) NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "fps" DOUBLE PRECISION NOT NULL,
    "video_codec" VARCHAR(32) NOT NULL,
    "video_bitrate" INTEGER NOT NULL,
    "audio_codec" VARCHAR(32) NOT NULL,
    "audio_bitrate" INTEGER NOT NULL,
    "audio_channels" INTEGER NOT NULL,
    "sample_rate" INTEGER NOT NULL DEFAULT 48000,
    "audio_bit_depth" INTEGER,
    "container" VARCHAR(32) NOT NULL,
    "color_space" VARCHAR(32) NOT NULL,
    "bit_depth" INTEGER NOT NULL,
    "audio_loudness" DOUBLE PRECISION NOT NULL,
    "builtin" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "master_specs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "master_renders" (
    "id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "spec_id" UUID NOT NULL,
    "job_id" UUID,
    "status" "MasterRenderStatus" NOT NULL DEFAULT 'PENDING',
    "storage_key" VARCHAR(512),
    "duration_ms" INTEGER,
    "size_bytes" BIGINT,
    "checksum" CHAR(64),
    "source_timeline_hash" CHAR(64),
    "rendered_at" TIMESTAMPTZ(3),
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "master_renders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "review_comments" (
    "id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "timecode_ms" INTEGER,
    "clip_ref" VARCHAR(64),
    "body" TEXT NOT NULL,
    "frame_key" VARCHAR(512),
    "status" "CommentStatus" NOT NULL DEFAULT 'OPEN',
    "reply" TEXT,
    "resolved_by_id" UUID,
    "resolved_at" TIMESTAMPTZ(3),
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "review_comments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_templates" (
    "id" UUID NOT NULL,
    "name" VARCHAR(128) NOT NULL,
    "nodes" JSONB NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "approval_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_instances" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "template_id" UUID NOT NULL,
    "status" "ApprovalStatus" NOT NULL DEFAULT 'PENDING',
    "current_order" INTEGER NOT NULL DEFAULT 1,
    "submitted_by_id" UUID NOT NULL,
    "submitted_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "approval_instances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_nodes" (
    "id" UUID NOT NULL,
    "instance_id" UUID NOT NULL,
    "order" INTEGER NOT NULL,
    "name" VARCHAR(128) NOT NULL,
    "type" "ApprovalType" NOT NULL,
    "status" "ApprovalNodeStatus" NOT NULL DEFAULT 'PENDING',
    "approver_id" UUID,
    "comment" TEXT,
    "acted_at" TIMESTAMPTZ(3),
    "return_to_stage" "ReturnableStage",
    "ip" VARCHAR(64),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "approval_nodes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_node_assignees" (
    "node_id" UUID NOT NULL,
    "approver_id" UUID NOT NULL,
    "decision" "ApprovalDecision",
    "comment" TEXT,
    "acted_at" TIMESTAMPTZ(3),
    "ip" VARCHAR(64),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "approval_node_assignees_pkey" PRIMARY KEY ("node_id","approver_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ai_providers_engine_id_key" ON "ai_providers"("engine_id");

-- CreateIndex
CREATE INDEX "idx_ai_providers_kind_state_deleted_at" ON "ai_providers"("kind", "state", "deleted_at");

-- CreateIndex
CREATE INDEX "idx_ai_models_category_deleted_at" ON "ai_models"("category", "deleted_at");

-- CreateIndex
CREATE INDEX "idx_ai_models_provider_id_deleted_at" ON "ai_models"("provider_id", "deleted_at");

-- CreateIndex
CREATE INDEX "idx_ai_workflows_kind_visibility_deleted_at" ON "ai_workflows"("kind", "visibility", "deleted_at");

-- CreateIndex
CREATE INDEX "idx_ai_workflows_department_id_deleted_at" ON "ai_workflows"("department_id", "deleted_at");

-- CreateIndex
CREATE INDEX "idx_ai_workflows_created_by_id_deleted_at" ON "ai_workflows"("created_by_id", "deleted_at");

-- CreateIndex
CREATE INDEX "idx_ai_workflows_tags" ON "ai_workflows" USING GIN ("tags");

-- CreateIndex
CREATE INDEX "idx_ai_workflow_revisions_created_by_id" ON "ai_workflow_revisions"("created_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_ai_workflow_revisions_workflow_id_version" ON "ai_workflow_revisions"("workflow_id", "version");

-- CreateIndex
CREATE INDEX "idx_ai_generation_jobs_workflow_id_version" ON "ai_generation_jobs"("workflow_id", "workflow_version");

-- CreateIndex
CREATE INDEX "idx_ai_generation_jobs_state_priority_queued_at" ON "ai_generation_jobs"("state", "priority" DESC, "queued_at");

-- CreateIndex
CREATE INDEX "idx_ai_generation_jobs_provider_id_state" ON "ai_generation_jobs"("provider_id", "state");

-- CreateIndex
CREATE INDEX "idx_ai_generation_jobs_creator_state_queued_at" ON "ai_generation_jobs"("created_by_id", "state", "queued_at");

-- CreateIndex
CREATE INDEX "idx_ai_generation_jobs_department_id_queued_at" ON "ai_generation_jobs"("department_id", "queued_at");

-- CreateIndex
CREATE INDEX "idx_ai_generation_jobs_worker_id" ON "ai_generation_jobs"("worker_id");

-- CreateIndex
CREATE INDEX "idx_ai_generation_outputs_job_id_ingested" ON "ai_generation_outputs"("job_id", "ingested");

-- CreateIndex
CREATE UNIQUE INDEX "uq_ai_generation_outputs_asset_job" ON "ai_generation_outputs"("asset_id", "job_id");

-- CreateIndex
CREATE INDEX "idx_ai_workers_provider_id_state" ON "ai_workers"("provider_id", "state");

-- CreateIndex
CREATE INDEX "idx_users_department_id_deleted_at" ON "users"("department_id", "deleted_at");

-- CreateIndex
CREATE UNIQUE INDEX "departments_code_key" ON "departments"("code");

-- CreateIndex
CREATE UNIQUE INDEX "departments_path_key" ON "departments"("path");

-- CreateIndex
CREATE INDEX "idx_departments_parent_id_deleted_at_order" ON "departments"("parent_id", "deleted_at", "order");

-- CreateIndex
CREATE INDEX "idx_departments_leader_id" ON "departments"("leader_id");

-- CreateIndex
CREATE UNIQUE INDEX "roles_code_key" ON "roles"("code");

-- CreateIndex
CREATE UNIQUE INDEX "permissions_code_key" ON "permissions"("code");

-- CreateIndex
CREATE INDEX "idx_user_roles_role_id" ON "user_roles"("role_id");

-- CreateIndex
CREATE INDEX "idx_role_permissions_permission_id" ON "role_permissions"("permission_id");

-- CreateIndex
CREATE INDEX "idx_audit_logs_actor_id_created_at" ON "audit_logs"("actor_id", "created_at");

-- CreateIndex
CREATE INDEX "idx_audit_logs_target_created_at" ON "audit_logs"("target_type", "target_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "assets_storage_key_key" ON "assets"("storage_key");

-- CreateIndex
CREATE INDEX "idx_assets_checksum_deleted_at" ON "assets"("checksum", "deleted_at");

-- CreateIndex
CREATE INDEX "idx_assets_department_id_deleted_at" ON "assets"("department_id", "deleted_at");

-- CreateIndex
CREATE INDEX "idx_assets_uploaded_by_id_deleted_at" ON "assets"("uploaded_by_id", "deleted_at");

-- CreateIndex
CREATE INDEX "idx_assets_status_type_deleted_at" ON "assets"("status", "type", "deleted_at");

-- CreateIndex
CREATE INDEX "idx_assets_is_public_deleted_at" ON "assets"("is_public", "deleted_at");

-- CreateIndex
CREATE INDEX "idx_assets_rights_expires_at" ON "assets"("rights_expires_at");

-- CreateIndex
CREATE INDEX "idx_assets_generated_by_job_id" ON "assets"("generated_by_job_id");

-- CreateIndex
CREATE INDEX "idx_assets_tags" ON "assets" USING GIN ("tags");

-- CreateIndex
CREATE UNIQUE INDEX "uq_assets_id_generated_by_job_id" ON "assets"("id", "generated_by_job_id");

-- CreateIndex
CREATE UNIQUE INDEX "upload_tickets_storage_upload_id_key" ON "upload_tickets"("storage_upload_id");

-- CreateIndex
CREATE UNIQUE INDEX "upload_tickets_storage_key_key" ON "upload_tickets"("storage_key");

-- CreateIndex
CREATE INDEX "idx_upload_tickets_owner_checksum_status" ON "upload_tickets"("uploaded_by_id", "checksum", "status");

-- CreateIndex
CREATE INDEX "idx_upload_tickets_status_expires_at" ON "upload_tickets"("status", "expires_at");

-- CreateIndex
CREATE INDEX "idx_upload_tickets_asset_id" ON "upload_tickets"("asset_id");

-- CreateIndex
CREATE INDEX "idx_upload_tickets_department_id" ON "upload_tickets"("department_id");

-- CreateIndex
CREATE UNIQUE INDEX "projects_code_key" ON "projects"("code");

-- CreateIndex
CREATE INDEX "idx_projects_department_id_deleted_at" ON "projects"("department_id", "deleted_at");

-- CreateIndex
CREATE INDEX "idx_projects_status_type_deleted_at" ON "projects"("status", "type", "deleted_at");

-- CreateIndex
CREATE INDEX "idx_projects_owner_id_deleted_at" ON "projects"("owner_id", "deleted_at");

-- CreateIndex
CREATE INDEX "idx_projects_cover_asset_id" ON "projects"("cover_asset_id");

-- CreateIndex
CREATE INDEX "idx_project_assets_project_id_selection" ON "project_assets"("project_id", "selection");

-- CreateIndex
CREATE INDEX "idx_project_assets_asset_id" ON "project_assets"("asset_id");

-- CreateIndex
CREATE INDEX "idx_project_assets_added_by_id" ON "project_assets"("added_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_project_assets_project_id_asset_id" ON "project_assets"("project_id", "asset_id");

-- CreateIndex
CREATE INDEX "idx_video_versions_project_status_deleted_at" ON "video_versions"("project_id", "status", "deleted_at");

-- CreateIndex
CREATE INDEX "idx_video_versions_production_stage_deleted_at" ON "video_versions"("production_stage", "deleted_at");

-- CreateIndex
CREATE INDEX "idx_video_versions_created_by_id" ON "video_versions"("created_by_id");

-- CreateIndex
CREATE INDEX "idx_video_versions_locked_by_id" ON "video_versions"("locked_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_video_versions_project_id_version_no" ON "video_versions"("project_id", "version_no");

-- CreateIndex
CREATE UNIQUE INDEX "uq_video_versions_id_project_id" ON "video_versions"("id", "project_id");

-- CreateIndex
CREATE INDEX "idx_version_snapshots_version_id_created_at" ON "version_snapshots"("version_id", "created_at");

-- CreateIndex
CREATE INDEX "idx_version_snapshots_created_by_id" ON "version_snapshots"("created_by_id");

-- CreateIndex
CREATE INDEX "idx_version_edit_locks_user_id" ON "version_edit_locks"("user_id");

-- CreateIndex
CREATE INDEX "idx_version_edit_locks_heartbeat_at" ON "version_edit_locks"("heartbeat_at");

-- CreateIndex
CREATE INDEX "idx_color_grades_version_scope_clip_order" ON "color_grades"("version_id", "scope", "clip_ref", "order");

-- CreateIndex
CREATE INDEX "idx_color_grades_lut_asset_id" ON "color_grades"("lut_asset_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_audio_envelopes_target" ON "audio_envelopes"("version_id", "track_id", "clip_ref") NULLS NOT DISTINCT;

-- CreateIndex
CREATE UNIQUE INDEX "media_jobs_idempotency_key_key" ON "media_jobs"("idempotency_key");

-- CreateIndex
CREATE INDEX "idx_media_jobs_status_run_after_created_at" ON "media_jobs"("status", "run_after", "created_at");

-- CreateIndex
CREATE INDEX "idx_media_jobs_target_type_id_job_type" ON "media_jobs"("target_type", "target_id", "type");

-- CreateIndex
CREATE INDEX "idx_platform_accounts_platform_status_deleted_at" ON "platform_accounts"("platform", "status", "deleted_at");

-- CreateIndex
CREATE INDEX "idx_platform_accounts_created_by_id" ON "platform_accounts"("created_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_platform_accounts_id_platform" ON "platform_accounts"("id", "platform");

-- CreateIndex
CREATE UNIQUE INDEX "platform_presets_code_key" ON "platform_presets"("code");

-- CreateIndex
CREATE UNIQUE INDEX "publish_tasks_idempotency_key_key" ON "publish_tasks"("idempotency_key");

-- CreateIndex
CREATE INDEX "idx_publish_tasks_project_status_created_at" ON "publish_tasks"("project_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "idx_publish_tasks_version_id_status" ON "publish_tasks"("version_id", "status");

-- CreateIndex
CREATE INDEX "idx_publish_tasks_status_scheduled_at" ON "publish_tasks"("status", "scheduled_at");

-- CreateIndex
CREATE INDEX "idx_publish_tasks_account_id_status" ON "publish_tasks"("account_id", "status");

-- CreateIndex
CREATE INDEX "idx_publish_tasks_platform_status" ON "publish_tasks"("platform", "status");

-- CreateIndex
CREATE INDEX "idx_publish_tasks_master_render_id" ON "publish_tasks"("master_render_id");

-- CreateIndex
CREATE INDEX "idx_publish_tasks_cover_asset_id" ON "publish_tasks"("cover_asset_id");

-- CreateIndex
CREATE INDEX "idx_publish_tasks_created_by_id" ON "publish_tasks"("created_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "master_specs_code_key" ON "master_specs"("code");

-- CreateIndex
CREATE INDEX "idx_master_specs_kind_deleted_at" ON "master_specs"("kind", "deleted_at");

-- CreateIndex
CREATE INDEX "idx_master_renders_version_spec_timeline_hash" ON "master_renders"("version_id", "spec_id", "source_timeline_hash");

-- CreateIndex
CREATE INDEX "idx_master_renders_spec_status_deleted_at" ON "master_renders"("spec_id", "status", "deleted_at");

-- CreateIndex
CREATE INDEX "idx_master_renders_job_id" ON "master_renders"("job_id");

-- CreateIndex
CREATE INDEX "idx_master_renders_created_by_id" ON "master_renders"("created_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_master_renders_id_version_id" ON "master_renders"("id", "version_id");

-- CreateIndex
CREATE INDEX "idx_review_comments_version_id_status" ON "review_comments"("version_id", "status");

-- CreateIndex
CREATE INDEX "idx_review_comments_version_id_timecode_ms" ON "review_comments"("version_id", "timecode_ms");

-- CreateIndex
CREATE INDEX "idx_review_comments_created_by_id" ON "review_comments"("created_by_id");

-- CreateIndex
CREATE INDEX "idx_review_comments_resolved_by_id" ON "review_comments"("resolved_by_id");

-- CreateIndex
CREATE INDEX "idx_approval_templates_active_deleted_at" ON "approval_templates"("active", "deleted_at");

-- CreateIndex
CREATE INDEX "idx_approval_templates_created_by_id" ON "approval_templates"("created_by_id");

-- CreateIndex
CREATE INDEX "idx_approval_instances_version_id_status" ON "approval_instances"("version_id", "status");

-- CreateIndex
CREATE INDEX "idx_approval_instances_project_submitted_at" ON "approval_instances"("project_id", "submitted_at");

-- CreateIndex
CREATE INDEX "idx_approval_instances_template_id" ON "approval_instances"("template_id");

-- CreateIndex
CREATE INDEX "idx_approval_instances_submitted_by_id" ON "approval_instances"("submitted_by_id");

-- CreateIndex
CREATE INDEX "idx_approval_nodes_approver_id" ON "approval_nodes"("approver_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_approval_nodes_instance_id_order" ON "approval_nodes"("instance_id", "order");

-- CreateIndex
CREATE INDEX "idx_approval_assignees_approver_id_decision" ON "approval_node_assignees"("approver_id", "decision");

-- AddForeignKey
ALTER TABLE "ai_models" ADD CONSTRAINT "ai_models_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "ai_providers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_workflows" ADD CONSTRAINT "ai_workflows_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_workflows" ADD CONSTRAINT "ai_workflows_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_workflow_revisions" ADD CONSTRAINT "ai_workflow_revisions_workflow_id_fkey" FOREIGN KEY ("workflow_id") REFERENCES "ai_workflows"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_workflow_revisions" ADD CONSTRAINT "ai_workflow_revisions_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_generation_jobs" ADD CONSTRAINT "ai_generation_jobs_workflow_id_fkey" FOREIGN KEY ("workflow_id") REFERENCES "ai_workflows"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ai_generation_jobs" ADD CONSTRAINT "ai_generation_jobs_workflow_id_workflow_version_fkey" FOREIGN KEY ("workflow_id", "workflow_version") REFERENCES "ai_workflow_revisions"("workflow_id", "version") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ai_generation_jobs" ADD CONSTRAINT "ai_generation_jobs_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "ai_providers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_generation_jobs" ADD CONSTRAINT "ai_generation_jobs_worker_id_fkey" FOREIGN KEY ("worker_id") REFERENCES "ai_workers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_generation_jobs" ADD CONSTRAINT "ai_generation_jobs_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_generation_jobs" ADD CONSTRAINT "ai_generation_jobs_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_generation_outputs" ADD CONSTRAINT "ai_generation_outputs_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "ai_generation_jobs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_generation_outputs" ADD CONSTRAINT "fk_ai_generation_outputs_asset_job" FOREIGN KEY ("asset_id", "job_id") REFERENCES "assets"("id", "generated_by_job_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ai_workers" ADD CONSTRAINT "ai_workers_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "ai_providers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "departments" ADD CONSTRAINT "departments_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "departments" ADD CONSTRAINT "departments_leader_id_fkey" FOREIGN KEY ("leader_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_roles" ADD CONSTRAINT "user_roles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_roles" ADD CONSTRAINT "user_roles_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "roles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "roles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_permission_id_fkey" FOREIGN KEY ("permission_id") REFERENCES "permissions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assets" ADD CONSTRAINT "assets_generated_by_job_id_fkey" FOREIGN KEY ("generated_by_job_id") REFERENCES "ai_generation_jobs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assets" ADD CONSTRAINT "assets_uploaded_by_id_fkey" FOREIGN KEY ("uploaded_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assets" ADD CONSTRAINT "assets_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "upload_tickets" ADD CONSTRAINT "upload_tickets_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "upload_tickets" ADD CONSTRAINT "upload_tickets_uploaded_by_id_fkey" FOREIGN KEY ("uploaded_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "upload_tickets" ADD CONSTRAINT "upload_tickets_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_cover_asset_id_fkey" FOREIGN KEY ("cover_asset_id") REFERENCES "assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_assets" ADD CONSTRAINT "project_assets_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_assets" ADD CONSTRAINT "project_assets_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_assets" ADD CONSTRAINT "project_assets_added_by_id_fkey" FOREIGN KEY ("added_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "video_versions" ADD CONSTRAINT "video_versions_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "video_versions" ADD CONSTRAINT "video_versions_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "video_versions" ADD CONSTRAINT "video_versions_locked_by_id_fkey" FOREIGN KEY ("locked_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "version_snapshots" ADD CONSTRAINT "version_snapshots_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "video_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "version_snapshots" ADD CONSTRAINT "version_snapshots_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "version_edit_locks" ADD CONSTRAINT "version_edit_locks_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "video_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "version_edit_locks" ADD CONSTRAINT "version_edit_locks_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "color_grades" ADD CONSTRAINT "color_grades_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "video_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "color_grades" ADD CONSTRAINT "color_grades_lut_asset_id_fkey" FOREIGN KEY ("lut_asset_id") REFERENCES "assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audio_envelopes" ADD CONSTRAINT "audio_envelopes_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "video_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "platform_accounts" ADD CONSTRAINT "platform_accounts_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "publish_tasks" ADD CONSTRAINT "publish_tasks_version_id_project_id_fkey" FOREIGN KEY ("version_id", "project_id") REFERENCES "video_versions"("id", "project_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "publish_tasks" ADD CONSTRAINT "publish_tasks_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "publish_tasks" ADD CONSTRAINT "publish_tasks_account_id_platform_fkey" FOREIGN KEY ("account_id", "platform") REFERENCES "platform_accounts"("id", "platform") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "publish_tasks" ADD CONSTRAINT "publish_tasks_cover_asset_id_fkey" FOREIGN KEY ("cover_asset_id") REFERENCES "assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "publish_tasks" ADD CONSTRAINT "publish_tasks_master_render_id_version_id_fkey" FOREIGN KEY ("master_render_id", "version_id") REFERENCES "master_renders"("id", "version_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "publish_tasks" ADD CONSTRAINT "publish_tasks_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "master_renders" ADD CONSTRAINT "master_renders_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "video_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "master_renders" ADD CONSTRAINT "master_renders_spec_id_fkey" FOREIGN KEY ("spec_id") REFERENCES "master_specs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "master_renders" ADD CONSTRAINT "master_renders_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "media_jobs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "master_renders" ADD CONSTRAINT "master_renders_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_comments" ADD CONSTRAINT "review_comments_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "video_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_comments" ADD CONSTRAINT "review_comments_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_comments" ADD CONSTRAINT "review_comments_resolved_by_id_fkey" FOREIGN KEY ("resolved_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_templates" ADD CONSTRAINT "approval_templates_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_instances" ADD CONSTRAINT "approval_instances_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "approval_instances" ADD CONSTRAINT "approval_instances_version_id_project_id_fkey" FOREIGN KEY ("version_id", "project_id") REFERENCES "video_versions"("id", "project_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "approval_instances" ADD CONSTRAINT "approval_instances_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "approval_templates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_instances" ADD CONSTRAINT "approval_instances_submitted_by_id_fkey" FOREIGN KEY ("submitted_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_nodes" ADD CONSTRAINT "approval_nodes_instance_id_fkey" FOREIGN KEY ("instance_id") REFERENCES "approval_instances"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_nodes" ADD CONSTRAINT "approval_nodes_approver_id_fkey" FOREIGN KEY ("approver_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_node_assignees" ADD CONSTRAINT "approval_node_assignees_node_id_fkey" FOREIGN KEY ("node_id") REFERENCES "approval_nodes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_node_assignees" ADD CONSTRAINT "approval_node_assignees_approver_id_fkey" FOREIGN KEY ("approver_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Active account identifiers can be reused after soft deletion.
CREATE UNIQUE INDEX "uq_users_active_username"
    ON "users" ("username") WHERE "deleted_at" IS NULL;
CREATE UNIQUE INDEX "uq_users_active_email"
    ON "users" ("email") WHERE "deleted_at" IS NULL AND "email" IS NOT NULL;

-- Concurrent requests must share the pending approval or the reusable render.
CREATE UNIQUE INDEX "uq_approval_instances_pending_version"
    ON "approval_instances" ("version_id") WHERE "status" = 'PENDING';
CREATE UNIQUE INDEX "uq_master_renders_reusable_source"
    ON "master_renders" ("version_id", "spec_id", "source_timeline_hash")
    WHERE "deleted_at" IS NULL AND "source_timeline_hash" IS NOT NULL
      AND "status" IN ('PENDING', 'RENDERING', 'READY');

ALTER TABLE "departments"
    ADD CONSTRAINT "ck_departments_parent_level" CHECK (("parent_id" IS NULL AND "level" = 0) OR ("parent_id" <> "id" AND "level" > 0));
ALTER TABLE "projects"
    ADD CONSTRAINT "ck_projects_budget_cents" CHECK ("budget_cents" >= 0);
ALTER TABLE "project_assets"
    ADD CONSTRAINT "ck_project_assets_rating" CHECK ("rating" BETWEEN 1 AND 5);
ALTER TABLE "video_versions"
    ADD CONSTRAINT "ck_video_versions_version_no" CHECK ("version_no" > 0);
ALTER TABLE "media_jobs"
    ADD CONSTRAINT "ck_media_jobs_progress_attempt" CHECK ("progress" BETWEEN 0 AND 100 AND "attempt" >= 0);
ALTER TABLE "ai_generation_jobs"
    ADD CONSTRAINT "ck_ai_generation_jobs_progress_attempt" CHECK ("progress" BETWEEN 0 AND 100 AND "attempt" >= 0);
ALTER TABLE "ai_workflows"
    ADD CONSTRAINT "ck_ai_workflows_department" CHECK ("visibility" <> 'DEPARTMENT' OR "department_id" IS NOT NULL);
ALTER TABLE "ai_workers"
    ADD CONSTRAINT "ck_ai_workers_capacity" CHECK ("concurrency" > 0 AND "running_jobs" >= 0);

ALTER TABLE "assets"
    ADD CONSTRAINT "ck_assets_size_bytes" CHECK ("size_bytes" > 0),
    ADD CONSTRAINT "ck_assets_source_provenance" CHECK (
        ("source" = 'AI_GENERATED' AND "generated_by_job_id" IS NOT NULL
          AND COALESCE(jsonb_typeof("provenance") = 'object', false))
        OR ("source" <> 'AI_GENERATED' AND "generated_by_job_id" IS NULL
          AND ("source" <> 'UPLOAD' OR "provenance" IS NULL))
    );

ALTER TABLE "ai_generation_outputs"
    ADD CONSTRAINT "ck_ai_generation_outputs_ingestion" CHECK (
         ("ingested" AND "asset_id" IS NOT NULL AND "ingested_at" IS NOT NULL)
         OR (NOT "ingested" AND "asset_id" IS NULL AND "ingested_at" IS NULL)
    );

