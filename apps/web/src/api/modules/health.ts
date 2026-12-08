import { healthResponseSchema } from '@video/contracts';

import { http } from '../client.js';

export async function getHealth(signal: AbortSignal) {
  const response = await http.get<unknown>('/health', { signal });
  return healthResponseSchema.parse(response.data);
}
