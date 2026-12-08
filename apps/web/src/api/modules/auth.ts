import {
  type LoginInput,
  sessionDtoSchema,
  signedOutSchema,
  successEnvelope,
} from '@video/contracts';

import { createTransport } from '../transport.js';

const transport = createTransport();
const sessionEnvelope = successEnvelope(sessionDtoSchema);

export async function login(input: LoginInput) {
  const response = await transport.post<unknown>('/auth/login', input);
  return sessionEnvelope.parse(response.data).data;
}

export async function refresh() {
  const response = await transport.post<unknown>('/auth/refresh');
  return sessionEnvelope.parse(response.data).data;
}

export async function logout() {
  const response = await transport.post<unknown>('/auth/logout');
  return successEnvelope(signedOutSchema).parse(response.data).data;
}
