import * as z from 'zod';
import { isKnownErrorCode, type KodaErrorCode } from '../errors';

/** `MessageParams` (errors.ts): values a client interpolates into a translated message. */
export const MessageParamsSchema = z.record(
  z.string().max(64),
  z.union([z.string().max(4_096), z.number()]),
);

export const MessageRefSchema = z.object({
  key: z.string().min(1).max(200),
  params: MessageParamsSchema.optional(),
});

/** `<module>.<reason>` (L00 §4.4, RECONCILIATION R17). */
export const ErrorCodeSchema = z.string().regex(/^[a-z_]+(\.[a-z_]+)+$/);

/** A code that is in the catalogue (errors.ts); use where only catalogued codes may appear. */
export const KnownErrorCodeSchema = ErrorCodeSchema.refine(isKnownErrorCode, {
  message: 'unknown error code',
}).transform((code) => code as KodaErrorCode);

/** `KodaErrorData` (errors.ts) as a schema, for validating errors received from another process. */
export const KodaErrorSchema = z.object({
  code: ErrorCodeSchema,
  retryable: z.boolean(),
  message: MessageRefSchema,
  detail: z.string().optional(),
  cause: z.object({ code: z.string() }).optional(),
});
