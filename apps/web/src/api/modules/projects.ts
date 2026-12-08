import {
  type ProjectAssetListQuery,
  type ProjectAssetPatch,
  type ProjectCreate,
  type ProjectListQuery,
  affectedAssetsSchema,
  projectAssetPreviewSchema,
  projectAssetsPageSchema,
  projectBinsSchema,
  projectCreateSchema,
  projectDtoSchema,
  projectsPageSchema,
  sortProgressDtoSchema,
  successEnvelope,
} from '@video/contracts';

import { http } from '../client.js';

const base = '/projects';
const path = (id: string) => `${base}/${id}`;

export async function listProjects(params: Partial<ProjectListQuery>) {
  const { data } = await http.get<unknown>(base, { params });
  return successEnvelope(projectsPageSchema).parse(data).data;
}

export async function getProject(id: string) {
  const { data } = await http.get<unknown>(path(id));
  return successEnvelope(projectDtoSchema).parse(data).data;
}

export async function createProject(input: ProjectCreate) {
  const { data } = await http.post<unknown>(base, projectCreateSchema.parse(input));
  return successEnvelope(projectDtoSchema).parse(data).data;
}

export async function listProjectAssets(
  id: string,
  params: Partial<ProjectAssetListQuery>,
  signal: AbortSignal,
) {
  const { data } = await http.get<unknown>(`${path(id)}/assets`, { params, signal });
  return successEnvelope(projectAssetsPageSchema).parse(data).data;
}

export async function getProjectAssetPreview(id: string, assetId: string, signal: AbortSignal) {
  const { data } = await http.get<unknown>(`${path(id)}/assets/${assetId}/preview`, { signal });
  return successEnvelope(projectAssetPreviewSchema).parse(data).data;
}

export async function getSortProgress(id: string) {
  const { data } = await http.get<unknown>(`${path(id)}/sort-progress`);
  return successEnvelope(sortProgressDtoSchema).parse(data).data;
}

export async function listBins(id: string) {
  const { data } = await http.get<unknown>(`${path(id)}/bins`);
  return successEnvelope(projectBinsSchema).parse(data).data;
}

export async function addToProject(id: string, assetIds: string[]) {
  const { data } = await http.post<unknown>(`${path(id)}/assets`, { assetIds });
  return successEnvelope(affectedAssetsSchema).parse(data).data;
}

export async function batchSort(id: string, items: ProjectAssetPatch[]) {
  const { data } = await http.post<unknown>(`${path(id)}/assets/batch-update`, { items });
  return successEnvelope(affectedAssetsSchema).parse(data).data;
}

export async function removeFromProject(id: string, assetId: string) {
  const { data } = await http.delete<unknown>(`${path(id)}/assets/${assetId}`);
  return successEnvelope(affectedAssetsSchema).parse(data).data;
}
