import {
  type AIContract,
  type AIModelInput,
  type AIProviderPatch,
  type AIProviderRegistration,
  type AIRunInput,
  type AIWorkflowInput,
  type AIWorkflowUpdate,
  type JsonValue,
  affectedAssetsSchema,
  aiGenerationJobDtoSchema,
  aiGenerationOutputDtoSchema,
  aiJobViewSchema,
  aiModelAdminDtoSchema,
  aiNodeTypesSchema,
  aiPreviewSchema,
  aiProviderAdminDtoSchema,
  aiProviderModelsSchema,
  aiQueueStatsSchema,
  aiQueueStatusSchema,
  aiWorkflowDtoSchema,
  aiWorkflowRevisionDtoSchema,
  jsonObjectSchema,
  pageOf,
  unknownSuccessEnvelope,
} from '@video/contracts';

import { http } from '../client.js';

export const aiApi = {
  catalog: () => read('/node-types', aiNodeTypesSchema),
  workflows: (keyword?: string) =>
    read('/workflows', pageOf(aiWorkflowDtoSchema), { keyword, sortBy: 'updatedAt' }),
  workflow: (id: string) => read('/workflows/' + id, aiWorkflowDtoSchema),
  create: (input: AIWorkflowInput) => write('POST', '/workflows', aiWorkflowDtoSchema, input),
  save: (id: string, input: AIWorkflowUpdate) =>
    write('PATCH', '/workflows/' + id, aiWorkflowDtoSchema, input),
  remove: (id: string) => write('DELETE', '/workflows/' + id, affectedAssetsSchema),
  duplicate: (id: string) => write('POST', `/workflows/${id}/duplicate`, aiWorkflowDtoSchema),
  import: (blueprint: Record<string, JsonValue>, name: string) =>
    write('POST', '/workflows/import', aiWorkflowDtoSchema, { blueprint, name }),
  export: (id: string) => read('/workflows/export/' + id, jsonObjectSchema),
  revisions: (id: string) =>
    read(`/workflows/${id}/revisions`, aiWorkflowRevisionDtoSchema.array()),
  rollback: (id: string, currentVersion: number, targetVersion: number) =>
    write('POST', `/workflows/${id}/revisions/rollback`, aiWorkflowDtoSchema, {
      currentVersion,
      targetVersion,
    }),
  jobs: (state?: string) => read('/jobs', pageOf(aiGenerationJobDtoSchema), { state }),
  job: (id: string) => read('/jobs/' + id, aiJobViewSchema),
  run: (input: AIRunInput) => write('POST', '/jobs', aiJobViewSchema, input),
  cancel: (id: string) => write('POST', `/jobs/${id}/cancel`, aiJobViewSchema),
  retry: (id: string) => write('POST', `/jobs/${id}/retry`, aiJobViewSchema),
  reingest: (id: string) => write('POST', `/outputs/${id}/ingest`, aiGenerationOutputDtoSchema),
  preview: (id: string) => read(`/outputs/${id}/preview`, aiPreviewSchema),
  queue: () => read('/queue', aiQueueStatusSchema),
  stats: () => read('/queue/stats', aiQueueStatsSchema),
  providers: () => read('/providers', aiProviderAdminDtoSchema.array()),
  provider: (input: AIProviderRegistration) =>
    write('POST', '/providers', aiProviderAdminDtoSchema, input),
  patchProvider: (id: string, input: AIProviderPatch) =>
    write('PATCH', '/providers/' + id, aiProviderAdminDtoSchema, input),
  deleteProvider: (id: string) => write('DELETE', '/providers/' + id, affectedAssetsSchema),
  probe: (id: string) => write('POST', `/providers/${id}/probe`, aiProviderAdminDtoSchema),
  inventory: (id: string) => read(`/providers/${id}/models`, aiProviderModelsSchema),
  sync: (id: string) => write('POST', `/providers/${id}/models/sync`, affectedAssetsSchema),
  models: () => read('/models', aiModelAdminDtoSchema.array()),
  model: (id: string | null, input: AIModelInput) =>
    write(id ? 'PATCH' : 'POST', id ? '/models/' + id : '/models', aiModelAdminDtoSchema, input),
  deleteModel: (id: string) => write('DELETE', '/models/' + id, affectedAssetsSchema),
};

async function read<T>(path: string, schema: AIContract<T>, params?: object): Promise<T> {
  const { data } = await http.get<unknown>('/ai' + path, { params });
  return schema.parse(unknownSuccessEnvelope.parse(data).data);
}
async function write<T>(
  method: string,
  path: string,
  schema: AIContract<T>,
  input?: unknown,
): Promise<T> {
  const { data } = await http.request<unknown>({ method, url: '/ai' + path, data: input });
  return schema.parse(unknownSuccessEnvelope.parse(data).data);
}
