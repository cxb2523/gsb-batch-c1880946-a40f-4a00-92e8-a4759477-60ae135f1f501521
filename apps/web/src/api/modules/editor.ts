import {
  type EditorAssetsQuery,
  type SaveTimelineInput,
  editorAssetsPageSchema,
  editorLockDtoSchema,
  editorRenderResultSchema,
  saveTimelineResultSchema,
  snapshotDtoSchema,
  successEnvelope,
  timelineDtoSchema,
  timelineSnapshotListSchema,
  versionDtoSchema,
  versionListSchema,
} from '@video/contracts';

import { http } from '../client.js';

const versions = (projectId: string) => `/projects/${projectId}/versions`;
const version = (id: string) => `/versions/${id}`;

export async function listVersions(projectId: string) {
  const { data } = await http.get<unknown>(versions(projectId));
  return successEnvelope(versionListSchema).parse(data).data;
}

export async function addVersion(projectId: string, title: string) {
  const { data } = await http.post<unknown>(versions(projectId), { title });
  return successEnvelope(versionDtoSchema).parse(data).data;
}

export async function getVersion(id: string) {
  const { data } = await http.get<unknown>(version(id));
  return successEnvelope(versionDtoSchema).parse(data).data;
}

export async function getTimeline(id: string) {
  const { data } = await http.get<unknown>(`${version(id)}/timeline`);
  return successEnvelope(timelineDtoSchema).parse(data).data;
}

export async function putTimeline(id: string, input: SaveTimelineInput) {
  const { data } = await http.put<unknown>(`${version(id)}/timeline`, input);
  return successEnvelope(saveTimelineResultSchema).parse(data).data;
}

export async function listPicked(id: string, params: EditorAssetsQuery, signal: AbortSignal) {
  const { data } = await http.get<unknown>(`${version(id)}/picked-assets`, { params, signal });
  return successEnvelope(editorAssetsPageSchema).parse(data).data;
}

export async function listSnapshots(id: string) {
  const { data } = await http.get<unknown>(`${version(id)}/snapshots`);
  return successEnvelope(timelineSnapshotListSchema).parse(data).data;
}

export async function getSnapshot(id: string, snapshotId: string) {
  const { data } = await http.get<unknown>(`${version(id)}/snapshots/${snapshotId}`);
  return successEnvelope(snapshotDtoSchema).parse(data).data;
}

export async function rollbackSnapshot(id: string, snapshotId: string, updatedAt: string) {
  const { data } = await http.post<unknown>(`${version(id)}/snapshots/${snapshotId}/rollback`, {
    updatedAt,
  });
  return successEnvelope(saveTimelineResultSchema).parse(data).data;
}

export async function heartbeat(id: string, phase: 'lock' | 'heartbeat') {
  const { data } = await http.post<unknown>(`${version(id)}/editor/${phase}`);
  return successEnvelope(editorLockDtoSchema).parse(data).data;
}

export async function getEditorLock(id: string) {
  const { data } = await http.get<unknown>(`${version(id)}/editor/lock`);
  return successEnvelope(editorLockDtoSchema.nullable()).parse(data).data;
}

export async function releaseEditor(id: string) {
  await http.delete(`${version(id)}/editor/lock`);
}

export async function submitRender(id: string, kind: 'preview' | 'export', startMs: number) {
  const { data } = await http.post<unknown>(
    `${version(id)}/${kind === 'preview' ? 'render-preview' : 'export-master'}`,
    kind === 'preview' ? { startMs, durationMs: 10000 } : undefined,
  );
  return successEnvelope(editorRenderResultSchema).parse(data).data;
}

export async function getRender(id: string, jobId: string) {
  const { data } = await http.get<unknown>(`${version(id)}/renders/${jobId}`);
  return successEnvelope(editorRenderResultSchema).parse(data).data;
}
