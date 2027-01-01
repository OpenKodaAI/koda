import * as z from 'zod';
import { invalid } from './auth';
export const label = z
  .string()
  .min(1)
  .max(256)
  // eslint-disable-next-line no-control-regex -- JSON Schema drops the Unicode flag needed by the Cc escape.
  .regex(/^[^\x00-\x1f\x7f-\x9f]+$/);
export const identifier = z.union([label, z.int().nonnegative()]).transform(String);
export function parse<T>(schema: z.ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data);
  return result.success ? result.data : invalid();
}
