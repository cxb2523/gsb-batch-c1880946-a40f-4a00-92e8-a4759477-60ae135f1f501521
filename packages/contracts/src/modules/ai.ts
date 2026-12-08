import { z } from 'zod';

import {
  boundedArray,
  boundedJsonObjectSchema,
  decimalIntegerSchema,
  entityDtoFields,
  idSchema,
  isoDateTimeSchema,
  jsonObjectSchema,
  jsonValueSchema,
  labelSchema,
  nonNegativeIntSchema,
  paginationQuerySchema,
  positiveIntSchema,
  progressSchema,
} from '../common/scalars.js';
import {
  aiEngineKindSchema,
  aiEngineStateSchema,
  aiJobPrioritySchema,
  aiJobStateSchema,
  aiMediaKindSchema,
  aiWorkflowVisibilitySchema,
} from '../domain-enums.js';

const nodeIdSchema = z.string().min(1).max(128);
const portSchema = z.object({ name: z.string().min(1), type: z.string().min(1) }).strict();
const outputRefSchema = z.object({ node: nodeIdSchema, slot: nonNegativeIntSchema }).strict();
export const workflowNodeSchema = z
  .object({
    id: nodeIdSchema,
    type: z.string().min(1).max(128),
    pos: z.object({ x: z.number().finite(), y: z.number().finite() }).strict(),
    title: z.string().max(128).optional(),
    params: boundedJsonObjectSchema,
    inputs: boundedArray(portSchema, 64),
    outputs: boundedArray(portSchema, 64),
    mode: z.enum(['ALWAYS', 'BYPASS', 'NEVER']).default('ALWAYS'),
    virtual: z.boolean().optional(),
    unserialized: boundedArray(z.string(), 64).optional(),
  })
  .strict();
const workflowLinkSchema = z
  .object({
    id: nodeIdSchema,
    from: outputRefSchema,
    to: z.object({ node: nodeIdSchema, name: z.string().min(1) }).strict(),
  })
  .strict();
export const workflowGraphSchema = z
  .object({
    version: z.literal(1),
    nodes: boundedArray(workflowNodeSchema, 1000),
    links: boundedArray(workflowLinkSchema, 5000),
    outputs: boundedArray(outputRefSchema, 100),
  })
  .strict()
  .superRefine((graph, ctx) => {
    if (new Set(graph.nodes.map((node) => node.id)).size !== graph.nodes.length) {
      ctx.addIssue({ code: 'custom', path: ['nodes'], message: '节点 ID 不可重复' });
    }
    if (new Set(graph.links.map((link) => link.id)).size !== graph.links.length) {
      ctx.addIssue({ code: 'custom', path: ['links'], message: '连线 ID 不可重复' });
    }
  });

export const storedProvenanceSchema = z.object({
  workflow: z.object({ id: idSchema, name: z.string(), version: positiveIntSchema }),
  engine: z.object({ kind: aiEngineKindSchema, engineId: z.string().min(1).max(64) }),
  models: z.array(
    z.object({
      name: z.string(),
      license: z.string().nullable(),
      licenseUrl: z.string().url().nullable().optional(),
      commercialUse: z.boolean(),
    }),
  ),
  params: boundedJsonObjectSchema,
  inputs: boundedArray(z.object({ assetId: idSchema, role: z.string().min(1) }), 64),
  generatedAt: isoDateTimeSchema,
  durationSec: z.number().nonnegative().finite().optional(),
  resolution: z
    .string()
    .regex(/^\d+x\d+$/)
    .optional(),
});
export const visibleProvenanceSchema = storedProvenanceSchema.extend({
  engine: z.object({ kind: aiEngineKindSchema }),
});

const providerFields = z
  .object({
    name: z.string().trim().min(1).max(64),
    kind: aiEngineKindSchema,
    engineId: labelSchema,
    baseUrl: z
      .string()
      .url()
      .max(512)
      .refine((url) => /^https?:\/\//i.test(url), '引擎地址须为 HTTP 或 HTTPS'),
    capabilities: boundedJsonObjectSchema.nullable().optional(),
    enabled: z.boolean().optional(),
  })
  .strict();
export const aiProviderInputSchema = providerFields.extend({
  credentials: boundedJsonObjectSchema.nullable().optional(),
});
export const aiProviderUpdateSchema = aiProviderInputSchema.partial();
export const aiProviderAdminDtoSchema = providerFields
  .required()
  .extend({
    ...entityDtoFields,
    credentialsConfigured: z.boolean(),
    state: aiEngineStateSchema,
    gpuInfo: jsonObjectSchema.nullable(),
    lastProbedAt: isoDateTimeSchema.nullable(),
    lastError: z.string().nullable(),
  })
  .strip();

const modelFields = z
  .object({
    name: z.string().trim().min(1).max(128),
    category: z.string().trim().min(1).max(32),
    source: labelSchema,
    license: z.string().max(128).nullable().optional(),
    licenseUrl: z.string().url().max(512).nullable().optional(),
    commercialUse: z.boolean().optional(),
    enabled: z.boolean().optional(),
  })
  .strict();
export const aiModelInputSchema = modelFields.extend({
  filename: z.string().max(255).nullable().optional(),
  vendorModelId: z.string().max(128).nullable().optional(),
  providerId: idSchema.nullable().optional(),
  sizeBytes: decimalIntegerSchema.nullable().optional(),
});
export const aiModelUpdateSchema = aiModelInputSchema.partial();
export const aiModelDtoSchema = modelFields.required().extend(entityDtoFields).strip();
export const aiModelAdminDtoSchema = aiModelInputSchema.required().extend(entityDtoFields).strip();

const workflowFields = z
  .object({
    name: z.string().trim().min(1).max(128),
    description: z.string().max(5000).nullable().optional(),
    paramsTemplate: boundedJsonObjectSchema.nullable().optional(),
    outputKind: aiMediaKindSchema.default('VIDEO'),
    tags: boundedArray(labelSchema, 30).default([]),
    visibility: aiWorkflowVisibilitySchema.default('DEPARTMENT'),
  })
  .strict();
export const aiWorkflowInputSchema = z.discriminatedUnion('kind', [
  workflowFields.extend({ kind: z.literal('LOCAL_COMFY'), graphJson: workflowGraphSchema }),
  workflowFields.extend({ kind: z.literal('VENDOR_API'), graphJson: boundedJsonObjectSchema }),
]);
export const aiWorkflowUpdateSchema = z.discriminatedUnion('kind', [
  workflowFields.partial().extend({
    kind: z.literal('LOCAL_COMFY'),
    graphJson: workflowGraphSchema.optional(),
    version: positiveIntSchema,
  }),
  workflowFields.partial().extend({
    kind: z.literal('VENDOR_API'),
    graphJson: boundedJsonObjectSchema.optional(),
    version: positiveIntSchema,
  }),
]);
const workflowDtoFields = {
  ...entityDtoFields,
  version: positiveIntSchema,
  departmentId: idSchema.nullable(),
  createdById: idSchema,
  isBuiltin: z.boolean(),
};
export const aiWorkflowDtoSchema = z.discriminatedUnion('kind', [
  workflowFields
    .required()
    .extend({
      ...workflowDtoFields,
      kind: z.literal('LOCAL_COMFY'),
      graphJson: workflowGraphSchema,
    })
    .strip(),
  workflowFields
    .required()
    .extend({ ...workflowDtoFields, kind: z.literal('VENDOR_API'), graphJson: jsonObjectSchema })
    .strip(),
]);
export const aiWorkflowRevisionDtoSchema = z.object({
  id: idSchema,
  workflowId: idSchema,
  version: positiveIntSchema,
  graphJson: z.union([workflowGraphSchema, jsonObjectSchema]),
  paramsTemplate: jsonObjectSchema.nullable(),
  note: z.string().nullable(),
  createdById: idSchema,
  createdAt: isoDateTimeSchema,
});
export const aiWorkflowListQuerySchema = paginationQuerySchema
  .extend({
    kind: aiEngineKindSchema.optional(),
    visibility: aiWorkflowVisibilitySchema.optional(),
    tag: labelSchema.optional(),
    sortBy: z.enum(['createdAt', 'updatedAt', 'name']).default('createdAt'),
  })
  .strict();
export const runAIWorkflowSchema = z
  .object({
    workflowId: idSchema,
    workflowVersion: positiveIntSchema,
    params: boundedJsonObjectSchema,
    priority: aiJobPrioritySchema.optional(),
  })
  .strict();
export const aiJobListQuerySchema = paginationQuerySchema
  .extend({
    state: aiJobStateSchema.optional(),
    kind: aiEngineKindSchema.optional(),
    workflowId: idSchema.optional(),
  })
  .strict();
export const aiGenerationOutputDtoSchema = z.object({
  ...entityDtoFields,
  jobId: idSchema,
  mediaKind: aiMediaKindSchema,
  assetId: idSchema.nullable(),
  ingested: z.boolean(),
  ingestedAt: isoDateTimeSchema.nullable(),
  filename: z.string(),
  sizeBytes: decimalIntegerSchema.nullable(),
  provenance: visibleProvenanceSchema,
});
export const aiGenerationJobDtoSchema = z.object({
  ...entityDtoFields,
  workflowId: idSchema,
  workflowVersion: positiveIntSchema,
  kind: aiEngineKindSchema,
  state: aiJobStateSchema,
  priority: aiJobPrioritySchema,
  progress: progressSchema,
  attempt: nonNegativeIntSchema,
  errorMessage: z.string().nullable(),
  cancelRequested: z.boolean(),
  createdById: idSchema,
  queuedAt: isoDateTimeSchema,
  startedAt: isoDateTimeSchema.nullable(),
  finishedAt: isoDateTimeSchema.nullable(),
});
export const aiGenerationJobDetailDtoSchema = aiGenerationJobDtoSchema.extend({
  outputs: z.array(aiGenerationOutputDtoSchema),
});
export const aiWorkerAdminDtoSchema = z.object({
  ...entityDtoFields,
  name: z.string(),
  providerId: idSchema,
  concurrency: positiveIntSchema,
  runningJobs: nonNegativeIntSchema,
  state: aiEngineStateSchema,
  gpuInfo: jsonObjectSchema.nullable(),
  lastSeenAt: isoDateTimeSchema.nullable(),
});
export const aiQueueDtoSchema = z.object({
  queued: nonNegativeIntSchema,
  running: nonNegativeIntSchema,
  position: positiveIntSchema.nullable(),
});
export const aiPortDefinitionSchema = portSchema.extend({
  required: z.boolean(),
  options: boundedArray(jsonValueSchema, 100).optional(),
  default: jsonValueSchema.optional(),
  min: z.number().finite().optional(),
  max: z.number().finite().optional(),
  step: z.number().positive().optional(),
  multiline: z.boolean().optional(),
});
export const aiNodeDefinitionSchema = z.object({
  type: z.string(),
  name: z.string(),
  category: z.string(),
  aliases: z.array(z.string()),
  inputs: z.array(aiPortDefinitionSchema),
  outputs: z.array(portSchema),
  outputNode: z.boolean(),
  listOutput: z.boolean(),
});
export const aiNodeTypesSchema = z.array(aiNodeDefinitionSchema);
export const aiNodeIssueSchema = z.object({ nodeId: nodeIdSchema, message: z.string().max(1000) });
export const aiJobViewSchema = aiGenerationJobDetailDtoSchema.extend({
  position: positiveIntSchema.nullable(),
  nodeErrors: z.array(aiNodeIssueSchema),
});
export const aiQueueStatusSchema = aiQueueDtoSchema.extend({
  workers: z.array(aiWorkerAdminDtoSchema),
  warning: z.boolean(),
  capacity: nonNegativeIntSchema,
  engineStates: z.array(
    z.object({
      kind: aiEngineKindSchema,
      state: aiEngineStateSchema,
      count: nonNegativeIntSchema,
    }),
  ),
  mockActive: z.boolean(),
});
export const aiQueueStatsSchema = z.object({
  succeeded: nonNegativeIntSchema,
  failed: nonNegativeIntSchema,
  canceled: nonNegativeIntSchema,
});
export const aiWorkflowImportSchema = z.object({
  name: z.string().trim().min(1).max(128),
  blueprint: boundedJsonObjectSchema,
});
export const aiRollbackSchema = z.object({
  currentVersion: positiveIntSchema,
  targetVersion: positiveIntSchema,
});
export const aiProviderRegistrationSchema = aiProviderInputSchema
  .omit({ credentials: true })
  .extend({ concurrency: positiveIntSchema.max(16).default(1) });
export const aiProviderPatchSchema = aiProviderRegistrationSchema
  .omit({ kind: true, engineId: true })
  .partial();
export const aiProviderModelsSchema = z.array(
  z.object({ category: z.string(), filename: z.string() }),
);
export const aiPreviewSchema = z.object({
  url: z.string().url().nullable(),
  downloadUrl: z.string().url().nullable(),
  status: z.string().nullable(),
});
export const aiLicenseWarningsSchema = z.array(
  z.object({
    assetId: idSchema,
    assetName: z.string(),
    workflow: z.string(),
    models: z.array(z.string()),
  }),
);
export type WorkflowGraph = z.infer<typeof workflowGraphSchema>;
export type WorkflowNode = z.infer<typeof workflowNodeSchema>;
export type AINodeType = z.infer<typeof aiNodeDefinitionSchema>;
export type AINodeIssue = z.infer<typeof aiNodeIssueSchema>;
export type AIRunInput = z.infer<typeof runAIWorkflowSchema>;
export type AIWorkflowInput = z.infer<typeof aiWorkflowInputSchema>;
export type AIWorkflowUpdate = z.infer<typeof aiWorkflowUpdateSchema>;
export type AIJobView = z.infer<typeof aiJobViewSchema>;
export type AIProviderRegistration = z.infer<typeof aiProviderRegistrationSchema>;
export type AIProviderPatch = z.infer<typeof aiProviderPatchSchema>;
export type AIModelInput = z.infer<typeof aiModelInputSchema>;
export type StoredProvenance = z.infer<typeof storedProvenanceSchema>;
export type VisibleProvenance = z.infer<typeof visibleProvenanceSchema>;
export type AIWorkflowDto = z.infer<typeof aiWorkflowDtoSchema>;
export type AIWorkflowRevisionDto = z.infer<typeof aiWorkflowRevisionDtoSchema>;
export type AIGenerationJobDto = z.infer<typeof aiGenerationJobDtoSchema>;
export type AIGenerationOutputDto = z.infer<typeof aiGenerationOutputDtoSchema>;
export type AIProviderAdminDto = z.infer<typeof aiProviderAdminDtoSchema>;
export type AIModelDto = z.infer<typeof aiModelDtoSchema>;
export type AIWorkerAdminDto = z.infer<typeof aiWorkerAdminDtoSchema>;
export type AIContract<T> = z.ZodType<T, z.ZodTypeDef, unknown>;
