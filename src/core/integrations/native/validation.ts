import * as z from 'zod';
import { invalid } from './auth';
export const label = z
  .string()
  .min(1)
  .max(256)
  // eslint-disable-next-line no-control-regex -- JSON Schema drops the Unicode flag needed by the Cc escape.
  .regex(/^[^\x00-\x1f\x7f-\x9f]+$/);
export const identifier = z.union([label, z.int().nonnegative()]).transform(String);
/**
 * A fact that only makes the answer better: who sent a mail, where a meeting is. When the service
 * leaves it out or sends something else, the answer goes on without it.
 */
export function extra<T>(schema: z.ZodType<T>) {
  return schema.optional().catch(undefined);
}
/** Facts that most services send as they are. */
export const words = z.string().max(8192);
export const page = z.url({ protocol: /^https$/ }).max(2048);
export function parse<T>(schema: z.ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data);
  return result.success ? result.data : invalid();
}
