import * as z from 'zod';
import { KodaError } from '../../kernel';

/** Keyset cursors of G's list queries: base64url JSON `[number, string|number]`. */

const CursorSchema = z.tuple([z.number().int(), z.union([z.string().max(64), z.number().int()])]);
export type Cursor = z.infer<typeof CursorSchema>;

export function decodeCursor(text: string): Cursor {
  try {
    const parsed = CursorSchema.safeParse(JSON.parse(Buffer.from(text, 'base64url').toString()));
    if (parsed.success) return parsed.data;
  } catch {
    // fall through
  }
  throw new KodaError('rpc.invalid_input', { detail: 'cursor' });
}

export function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString('base64url');
}

/** Splits a `limit + 1` result into a page and its next cursor. */
export function pageOf<R, T>(
  rows: readonly R[],
  limit: number,
  view: (row: R) => T,
  key: (row: R) => Cursor,
): { items: T[]; nextCursor: string | null } {
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const nextCursor = rows.length > limit && last !== undefined ? encodeCursor(key(last)) : null;
  return { items: page.map(view), nextCursor };
}
