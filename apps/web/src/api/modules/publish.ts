import {
  type PlatformAccountInput,
  type PlatformAccountUpdate,
  type PublishPlanInput,
  type PublishTaskListQuery,
  platformAccountDtoSchema,
  platformAccountPageSchema,
  platformPresetDtoSchema,
  publishMockVideoSchema,
  publishSourcesSchema,
  publishTaskDtoSchema,
  publishTaskPageSchema,
  successEnvelope,
} from '@video/contracts';

import { http } from '../client.js';

export const publishApi = {
  async platforms() {
    const { data } = await http.get<unknown>('/platforms');
    return successEnvelope(platformPresetDtoSchema.array()).parse(data).data;
  },
  async accounts(page = 1) {
    const { data } = await http.get<unknown>('/platform-accounts', {
      params: { page, pageSize: 80 },
    });
    return successEnvelope(platformAccountPageSchema).parse(data).data;
  },
  async addAccount(input: PlatformAccountInput) {
    const { data } = await http.post<unknown>('/platform-accounts', input);
    return successEnvelope(platformAccountDtoSchema).parse(data).data;
  },
  async updateAccount(id: string, input: PlatformAccountUpdate) {
    const { data } = await http.patch<unknown>('/platform-accounts/' + id, input);
    return successEnvelope(platformAccountDtoSchema).parse(data).data;
  },
  async authorize(id: string) {
    const { data } = await http.post<unknown>('/platform-accounts/' + id + '/mock-authorize');
    return successEnvelope(platformAccountDtoSchema).parse(data).data;
  },
  async sources(id: string) {
    const { data } = await http.get<unknown>('/versions/' + id + '/publish-sources');
    return successEnvelope(publishSourcesSchema).parse(data).data;
  },
  async submit(id: string, input: PublishPlanInput) {
    const { data } = await http.post<unknown>('/versions/' + id + '/publish-plan', input);
    return successEnvelope(publishTaskDtoSchema.array()).parse(data).data;
  },
  async list(params: PublishTaskListQuery) {
    const { data } = await http.get<unknown>('/publish-tasks', { params });
    return successEnvelope(publishTaskPageSchema).parse(data).data;
  },
  async action(id: string, action: 'retry' | 'cancel') {
    const { data } = await http.post<unknown>('/publish-tasks/' + id + '/' + action);
    return successEnvelope(publishTaskDtoSchema).parse(data).data;
  },
  async video(id: string) {
    const { data } = await http.get<unknown>('/publish-tasks/' + id + '/mock-video');
    return successEnvelope(publishMockVideoSchema).parse(data).data;
  },
};
