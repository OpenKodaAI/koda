import { refuse } from './refuse';

/** The syntax of event and webhook filters (L18 §5.6): `name:value`, `!name:value`, `/pointer:value`. */

const NAMES = ['label', 'branch', 'author', 'repo', 'action', 'status', 'base', 'conclusion'];
const MAX = { clauses: 10, chars: 512 };
const POINTER = /^(?:\/(?:[^~/]|~[01])*)+$/;

interface Clause {
  negated: boolean;
  path: string;
  value: string;
}

const invalid = (column: number): never => refuse('automation.invalid_filter', { column });

function readValue(text: string, start: number) {
  if (text[start] !== '"') {
    const space = text.indexOf(' ', start);
    const end = space < 0 ? text.length : space;
    const value = text.slice(start, end);
    const quote = value.indexOf('"');
    if (quote >= 0) invalid(start + quote + 1);
    if (value === '') invalid(start + 1);
    return { value, end };
  }
  const close = text.indexOf('"', start + 1);
  if (close < 0) invalid(start + 1);
  if (close + 1 < text.length && text[close + 1] !== ' ') invalid(close + 2);
  return { value: text.slice(start + 1, close), end: close + 1 };
}

/** Refuses with the column, counted from 1. `names`: the fields of the event it is for. */
export function parseFilter(text: string, names: readonly string[] = []): Clause[] {
  if (text.length > MAX.chars) invalid(MAX.chars + 1);
  const clauses: Clause[] = [];
  let at = 0;
  while (at < text.length) {
    if (text[at] === ' ') {
      at += 1;
      continue;
    }
    if (clauses.length === MAX.clauses) invalid(at + 1);
    const negated = text[at] === '!';
    const start = negated ? at + 1 : at;
    const colon = text.indexOf(':', start);
    const space = text.indexOf(' ', start);
    if (colon < 0 || (space >= 0 && space < colon)) invalid(start + 1);
    const path = text.slice(start, colon);
    if (!NAMES.includes(path) && !names.includes(path) && !POINTER.test(path)) invalid(start + 1);
    const { value, end } = readValue(text, colon + 1);
    clauses.push({ negated, path, value });
    at = end;
  }
  return clauses;
}

/** Whether Koda's own sample delivery passes: it has no field, so only `!` clauses hold. */
export const acceptsSample = (text: string) => parseFilter(text).every(({ negated }) => negated);
