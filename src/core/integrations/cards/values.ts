import * as z from 'zod';

/** Reads single facts out of an answer that no schema describes. Nothing here guesses a value. */

const Record_ = z.record(z.string(), z.unknown());
export type Fields = Record<string, unknown>;

export function fields(value: unknown): Fields | null {
  if (Array.isArray(value)) return null;
  return Record_.safeParse(value).data ?? null;
}

/**
 * The values at `a.b`, or at `a[].b` for each entry of `a`. `a.length` counts a list, and `a+b` is
 * both in one line, as a full name.
 */
export function valuesAt(value: unknown, path: string): unknown[] {
  if (path.includes('+')) {
    const parts = path.split('+').flatMap((one) => line(valuesAt(value, one)[0]) ?? []);
    return parts.length ? [parts.join(' ')] : [];
  }
  let found: unknown[] = [value];
  for (const part of path.split('.')) {
    const many = part.endsWith('[]');
    const name = many ? part.slice(0, -2) : part;
    found = found.flatMap((one) => {
      const next = Array.isArray(one) && name === 'length' ? one.length : fields(one)?.[name];
      if (many) return Array.isArray(next) ? (next as unknown[]) : [];
      return next === undefined || next === null ? [] : [next];
    });
  }
  return found;
}

const CONTROL = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu;

function cut(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : text;
}

/** One line: what a title, a name or a label is. */
export function line(value: unknown, max = 200): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value !== 'string') return undefined;
  const text = value.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();
  return text === '' ? undefined : cut(text, max);
}

/** Several lines, as the service wrote them. */
export function prose(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value
    .replace(/\r\n?/g, '\n')
    .replace(/[^\P{C}\n\t]/gu, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return text === '' ? undefined : cut(text, max);
}

export function web(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 2_048) return undefined;
  if (!URL.canParse(value)) return undefined;
  const url = new URL(value);
  return url.protocol === 'https:' && url.username === '' && url.password === ''
    ? url.href
    : undefined;
}

export function whole(value: unknown): number | undefined {
  const number = typeof value === 'string' && /^\d{1,15}$/.test(value) ? Number(value) : value;
  return typeof number === 'number' && Number.isSafeInteger(number) && number >= 0
    ? number
    : undefined;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** A date and a time. Without a zone it is no instant, and the caller says which zone it is. */
const TIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/;
const ZONED = /(?:Z|[+-]\d{2}:?\d{2})$/i;
/** From here on a number is milliseconds: as seconds it would be the year 5138. */
const MILLISECONDS = 100_000_000_000;

export function isDay(value: unknown): value is string {
  return typeof value === 'string' && DAY.test(value);
}

/** An instant, from a date, an ISO time or the number that a service counts from 1970. */
export function instant(value: unknown): string | undefined {
  let ms: number;
  if (
    typeof value === 'number' ||
    (typeof value === 'string' && /^\d{9,16}(\.\d+)?$/.test(value))
  ) {
    const number = Number(value);
    ms = number >= MILLISECONDS ? number : number * 1_000;
  } else if (isDay(value)) ms = Date.parse(`${value}T00:00:00Z`);
  else if (typeof value === 'string' && TIME.test(value))
    ms = Date.parse(ZONED.test(value) ? value : `${value}Z`);
  // The date of a mail: `Fri, 1 Jan 2027 10:00:00 +0000`.
  else if (typeof value === 'string' && /\d{4} \d{2}:\d{2}/.test(value)) ms = Date.parse(value);
  else return undefined;
  const year = Number.isFinite(ms) ? new Date(ms).getUTCFullYear() : 0;
  return year >= 1970 && year <= 9999 ? new Date(ms).toISOString() : undefined;
}

/** `PT1H2M3S`, which video services use, or a number of seconds. */
export function seconds(value: unknown): number | undefined {
  const match =
    typeof value === 'string'
      ? /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(value)
      : null;
  if (!match) return whole(value);
  const [, days = 0, hours = 0, minutes = 0, rest = 0] = match.map((one) => Number(one ?? 0));
  return days * 86_400 + hours * 3_600 + minutes * 60 + rest;
}
