import { Buffer } from 'node:buffer';
import type * as z from 'zod';
import { invalid } from './context';

/** A page closes before this many characters, far below the message limit (L17 §5.8). */
export const PAGE_CHARS = 512 * 1024;

export const encodeCursor = (value: readonly (string | number)[]): string =>
  Buffer.from(JSON.stringify(value)).toString('base64url');

export function decodeCursor<T>(schema: z.ZodType<T>, text: string): T {
  try {
    const parsed = schema.safeParse(JSON.parse(Buffer.from(text, 'base64url').toString()));
    if (parsed.success) return parsed.data;
  } catch {
    // Not JSON: the same answer as a cursor of another list.
  }
  throw invalid('cursor');
}

/** The leading items that fit in one page; always at least one. */
export function fitting<T>(items: readonly T[]): T[] {
  let size = 0;
  const cut = items.findIndex((item, index) => {
    size += JSON.stringify(item).length;
    return index > 0 && size > PAGE_CHARS;
  });
  return cut < 0 ? [...items] : items.slice(0, cut);
}
