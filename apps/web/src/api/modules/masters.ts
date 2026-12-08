import {
  type MasterListQuery,
  type MasterSpecInput,
  type MasterSpecUpdate,
  affectedAssetsSchema,
  masterDownloadDtoSchema,
  masterPageSchema,
  masterRenderDtoSchema,
  masterSpecDtoSchema,
  masterVersionOptionsSchema,
  successEnvelope,
} from '@video/contracts';

import { http } from '../client.js';

export const masterApi = {
  async list(params: MasterListQuery) {
    const { data } = await http.get<unknown>('/masters', { params });
    return successEnvelope(masterPageSchema).parse(data).data;
  },
  async versions(keyword: string) {
    const { data } = await http.get<unknown>('/masters/versions', { params: { keyword } });
    return successEnvelope(masterVersionOptionsSchema).parse(data).data;
  },
  async specs() {
    const { data } = await http.get<unknown>('/master-specs');
    return successEnvelope(masterSpecDtoSchema.array()).parse(data).data;
  },
  async createSpec(input: MasterSpecInput) {
    const { data } = await http.post<unknown>('/master-specs', input);
    return successEnvelope(masterSpecDtoSchema).parse(data).data;
  },
  async updateSpec(id: string, input: MasterSpecUpdate) {
    const { data } = await http.put<unknown>('/master-specs/' + id, input);
    return successEnvelope(masterSpecDtoSchema).parse(data).data;
  },
  async removeSpec(id: string) {
    const { data } = await http.delete<unknown>('/master-specs/' + id);
    return successEnvelope(affectedAssetsSchema).parse(data).data;
  },
  async render(versionId: string, specIds: string[]) {
    const { data } = await http.post<unknown>('/versions/' + versionId + '/masters', { specIds });
    return successEnvelope(masterRenderDtoSchema.array()).parse(data).data;
  },
  async download(id: string) {
    const { data } = await http.post<unknown>('/masters/' + id + '/download-url');
    return successEnvelope(masterDownloadDtoSchema).parse(data).data;
  },
  async remove(id: string) {
    const { data } = await http.delete<unknown>('/masters/' + id);
    return successEnvelope(affectedAssetsSchema).parse(data).data;
  },
};
