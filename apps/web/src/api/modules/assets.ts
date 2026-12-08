import {
  type AssetListQuery,
  type AssetUpdate,
  type UploadTicketInput,
  type UploadedPart,
  affectedAssetsSchema,
  assetDtoSchema,
  assetStatusDtoSchema,
  assetsPageSchema,
  completeUploadDtoSchema,
  dedupCheckDtoSchema,
  successEnvelope,
  uploadTicketDtoSchema,
  uploadedPartsDtoSchema,
} from '@video/contracts';

import { http } from '../client.js';

const base = '/assets';
export async function listAssets(params: Partial<AssetListQuery>) {
  const { data } = await http.get<unknown>(base, { params });
  return successEnvelope(assetsPageSchema).parse(data).data;
}
export async function getAsset(id: string) {
  const { data } = await http.get<unknown>(base + '/' + id);
  return successEnvelope(assetDtoSchema).parse(data).data;
}
export async function getAssetStatus(id: string) {
  const { data } = await http.get<unknown>(base + '/' + id + '/status');
  return successEnvelope(assetStatusDtoSchema).parse(data).data;
}
export async function dedupAsset(checksum: string, signal: AbortSignal) {
  const { data } = await http.post<unknown>(base + '/dedup-check', { checksum }, { signal });
  return successEnvelope(dedupCheckDtoSchema).parse(data).data;
}
export async function uploadTicket(input: UploadTicketInput, signal: AbortSignal) {
  const { data } = await http.post<unknown>(base + '/upload-tickets', input, { signal });
  return successEnvelope(uploadTicketDtoSchema).parse(data).data;
}
export async function storedParts(id: string, signal: AbortSignal) {
  const { data } = await http.get<unknown>(base + '/upload-tickets/' + id + '/parts', { signal });
  return successEnvelope(uploadedPartsDtoSchema).parse(data).data.uploadedParts;
}
export async function completeAsset(id: string, parts: UploadedPart[], signal: AbortSignal) {
  const { data } = await http.post<unknown>(
    base + '/upload-tickets/' + id + '/complete',
    { parts },
    { signal },
  );
  return successEnvelope(completeUploadDtoSchema).parse(data).data;
}
export async function updateAsset(id: string, input: AssetUpdate) {
  const { data } = await http.patch<unknown>(base + '/' + id, input);
  return successEnvelope(assetDtoSchema).parse(data).data;
}
export async function tagAssets(assetIds: string[], tags: string[]) {
  const { data } = await http.post<unknown>(base + '/bulk-tags', { assetIds, tags });
  return successEnvelope(affectedAssetsSchema).parse(data).data;
}
export async function deleteAssets(assetIds: string[]) {
  const { data } = await http.post<unknown>(base + '/bulk-delete', { assetIds });
  return successEnvelope(affectedAssetsSchema).parse(data).data;
}
export async function regenerateAsset(id: string) {
  const { data } = await http.post<unknown>(base + '/' + id + '/regenerate-proxy');
  return successEnvelope(assetStatusDtoSchema).parse(data).data;
}
