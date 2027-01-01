import * as z from 'zod';
import { KodaError } from '../../kernel';

/** What both trackers need to read an answer. */

export function parsed<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new KodaError('tasks.external_unparseable');
  return result.data;
}

/** A time as either tracker writes it, in ms. */
export const Time = z.string().transform((text, context) => {
  const at = Date.parse(text);
  if (Number.isFinite(at)) return at;
  context.addIssue({ code: 'custom', message: 'no time' });
  return z.NEVER;
});

export const HttpsUrl = z.string().refine((text) => {
  try {
    return new URL(text).protocol === 'https:' && text.length <= 2_048;
  } catch {
    return false;
  }
});

/** The newest time of each field. */
export function newest<K extends string>(
  changes: readonly (readonly [K, number])[],
): Partial<Record<K, number>> {
  const times: Partial<Record<K, number>> = {};
  for (const [field, at] of changes) times[field] = Math.max(times[field] ?? 0, at);
  return times;
}

/** `ENG-12`, also at the end of an issue's address. */
export function keyIn(text: string): string | undefined {
  const words = text.trim();
  const found =
    /^([A-Za-z][A-Za-z0-9_]{0,31}-\d{1,9})$/.exec(words) ??
    /^https:\/\/[^/\s]+\/(?:[^\s?#]*\/)?(?:issue|browse|issues)\/([A-Za-z][A-Za-z0-9_]{0,31}-\d{1,9})(?:[/?#]|$)/.exec(
      words,
    ) ??
    /^https:\/\/[^/\s]+\/\S*[?&]selectedIssue=([A-Za-z][A-Za-z0-9_]{0,31}-\d{1,9})(?:&|$)/.exec(
      words,
    );
  return found?.[1]?.toUpperCase();
}
