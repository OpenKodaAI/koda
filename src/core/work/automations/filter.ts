import { KodaError } from '../../kernel';

/** Event and webhook filters (L18 §5.6): every clause has to hold. */

export const FILTER_LIMITS = { clauses: 10, chars: 512 } as const;

/** Where each short name is found in a body that came straight from a sender. */
const ALIASES: Readonly<Record<string, readonly string[]>> = {
  label: ['/label/name', '/issue/labels', '/pull_request/labels', '/labels'],
  branch: [
    '/pull_request/head/ref',
    '/workflow_run/head_branch',
    '/check_suite/head_branch',
    '/ref_name',
    '/branch',
    '/ref',
  ],
  author: [
    '/comment/user/login',
    '/review/user/login',
    '/issue/user/login',
    '/pull_request/user/login',
    '/sender/login',
    '/author',
  ],
  repo: ['/repository/full_name', '/repo'],
  action: ['/action'],
  status: ['/deployment_status/state', '/workflow_run/status', '/state', '/status'],
  base: ['/pull_request/base/ref', '/base'],
  conclusion: [
    '/workflow_run/conclusion',
    '/check_suite/conclusion',
    '/check_run/conclusion',
    '/conclusion',
  ],
};

export interface FilterSubject {
  payload: unknown;
  /** The short names of a normalised event. Without them they are looked up in the payload. */
  fields?: Readonly<Record<string, unknown>>;
}

interface Clause {
  negated: boolean;
  path: string;
  value(text: string): boolean;
}
export type Filter = readonly Clause[];

const invalid = (column: number) =>
  new KodaError('automation.invalid_filter', { params: { column } });

/**
 * `*` matches any run of characters. Written out instead of a regular expression, because the text
 * comes from a stranger: this one is at worst the product of both lengths.
 */
function wildcard(value: string): (text: string) => boolean {
  const pattern = value.toLowerCase();
  return (raw) => {
    const text = raw.toLowerCase();
    let at = 0;
    let p = 0;
    let star = -1;
    let resume = 0;
    while (at < text.length) {
      if (pattern[p] === '*') {
        star = p;
        p += 1;
        resume = at;
      } else if (p < pattern.length && pattern[p] === text[at]) {
        p += 1;
        at += 1;
      } else if (star >= 0) {
        resume += 1;
        at = resume;
        p = star + 1;
      } else return false;
    }
    while (pattern[p] === '*') p += 1;
    return p === pattern.length;
  };
}

function readValue(text: string, start: number): { value: string; end: number } {
  if (text[start] !== '"') {
    const space = text.indexOf(' ', start);
    const end = space < 0 ? text.length : space;
    const value = text.slice(start, end);
    const quote = value.indexOf('"');
    if (quote >= 0) throw invalid(start + quote + 1);
    if (value === '') throw invalid(start + 1);
    return { value, end };
  }
  const close = text.indexOf('"', start + 1);
  if (close < 0) throw invalid(start + 1);
  if (close + 1 < text.length && text[close + 1] !== ' ') throw invalid(close + 2);
  return { value: text.slice(start + 1, close), end: close + 1 };
}

function readPath(
  text: string,
  start: number,
  names: readonly string[],
): { path: string; end: number } {
  const end = text.indexOf(':', start);
  const space = text.indexOf(' ', start);
  if (end < 0 || (space >= 0 && space < end)) throw invalid(start + 1);
  const path = text.slice(start, end);
  const known =
    Object.hasOwn(ALIASES, path) || names.includes(path) || /^(?:\/(?:[^~/]|~[01])*)+$/.test(path);
  if (!known) throw invalid(start + 1);
  return { path, end: end + 1 };
}

/**
 * Throws `automation.invalid_filter` with the column, counted from 1. `names` are the fields of the
 * event the filter is for.
 */
export function parseFilter(text: string, names: readonly string[] = []): Filter {
  if (text.length > FILTER_LIMITS.chars) throw invalid(FILTER_LIMITS.chars + 1);
  const clauses: Clause[] = [];
  let at = 0;
  while (at < text.length) {
    if (text[at] === ' ') {
      at += 1;
      continue;
    }
    if (clauses.length === FILTER_LIMITS.clauses) throw invalid(at + 1);
    const negated = text[at] === '!';
    const { path, end } = readPath(text, negated ? at + 1 : at, names);
    const { value, end: next } = readValue(text, end);
    clauses.push({ negated, path, value: wildcard(value) });
    at = next;
  }
  return clauses;
}

/** RFC 6901. Undefined when a step is missing. */
export function readPointer(value: unknown, pointer: string): unknown {
  let current = value;
  for (const raw of pointer.split('/').slice(1)) {
    const key = raw.replaceAll('~1', '/').replaceAll('~0', '~');
    if (current === null || typeof current !== 'object' || !Object.hasOwn(current, key))
      return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

/** What a clause can compare: a plain value, or the name of a labelled thing. */
function comparable(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(comparable);
  if (value !== null && typeof value === 'object') {
    const name = (value as Record<string, unknown>)['name'];
    return typeof name === 'string' ? [name] : [];
  }
  return value === undefined ? [] : [String(value)];
}

function valuesOf(path: string, { payload, fields }: FilterSubject): string[] {
  if (path.startsWith('/')) return comparable(readPointer(payload, path));
  if (fields) return Object.hasOwn(fields, path) ? comparable(fields[path]) : [];
  for (const pointer of ALIASES[path] ?? []) {
    const found = comparable(readPointer(payload, pointer));
    if (found.length > 0) {
      return path === 'branch' ? found.map((ref) => ref.replace(/^refs\/heads\//, '')) : found;
    }
  }
  return [];
}

export function matches(filter: Filter, subject: FilterSubject): boolean {
  return filter.every(
    ({ negated, path, value }) => valuesOf(path, subject).some(value) !== negated,
  );
}
