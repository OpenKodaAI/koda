import * as z from 'zod';
import { KodaError } from '../../kernel';
import type { Client } from './request';
import { identifier, parse } from './validation';
import type { NativeResult } from './ports';

export const positive = z.int().positive();
export const slug = z.string().regex(/^(?!\.{1,2}$)[a-zA-Z0-9_.-]{1,128}$/);
export const path = z
  .string()
  .min(1)
  .max(1024)
  .refine((v) => v.split('/').every((p) => slug.safeParse(p).success));
export const message = z.string().min(1).max(32768);
export const content = z.object({
  encoding: z.literal('base64'),
  content: z.string().max(1024 * 1024),
});
export const created = z.object({ id: identifier });

export function operation<I, O>(
  input: z.ZodType<I>,
  output: z.ZodType<O>,
  call: (client: Client, args: I) => Promise<unknown>,
  id?: (data: O) => string,
) {
  return {
    input,
    prepare(raw: unknown) {
      const result = input.safeParse(raw);
      if (!result.success) throw new KodaError('tool.invalid_input');
      return async (client: Client): Promise<NativeResult> => {
        const data = parse(output, await call(client, result.data));
        return { data, ...(id ? { vendorItemId: id(data) } : {}) };
      };
    },
  };
}
export type Handlers = Record<string, ReturnType<typeof operation>>;
