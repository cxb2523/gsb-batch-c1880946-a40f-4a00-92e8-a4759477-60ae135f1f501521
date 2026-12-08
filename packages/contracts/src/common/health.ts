import { z } from 'zod';

import { successEnvelope } from './envelope.js';

export const healthResponseSchema = successEnvelope(z.object({ status: z.literal('ok') }));
export type HealthResponse = z.infer<typeof healthResponseSchema>;
