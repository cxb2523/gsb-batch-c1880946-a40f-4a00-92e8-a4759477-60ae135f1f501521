import { z } from 'zod';

import { errorCodeSchema } from '../errors.js';

export function successEnvelope<T extends z.ZodTypeAny>(data: T) {
  return z.object({
    success: z.literal(true),
    data,
    meta: z.object({ requestId: z.string() }),
  });
}
export const unknownSuccessEnvelope = successEnvelope(z.unknown());

export const errorEnvelopeSchema = z.object({
  success: z.literal(false),
  error: z.object({
    code: errorCodeSchema,
    message: z.string(),
    requestId: z.string(),
    details: z.array(z.object({ field: z.string().optional(), message: z.string() })).optional(),
  }),
});
