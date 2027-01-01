import { isPullQuery } from '@koda/contracts/lib/pull-query';
import type { SearchScope } from '@koda/contracts/entities/search';
import { normalize } from '@koda/contracts/lib/fuzzy';
import { exactTaskKey } from './task-key';

/**
 * Turning user input into FTS5 queries (L25 §5.1 rules 1 and 3, §7). User text never reaches
 * `MATCH` as syntax: every token is a quoted string (quotes doubled), so `"`, `*`, `NEAR(`, `AND`,
 * `-`, `:` and `^` are always literal. Pure.
 */

/** A scope prefix the renderer answers alone (`>` commands, `/` settings; L25 §5.1 rule 1). */
export const RENDERER_ONLY = 'renderer-only';

export interface ReadQuery {
  /** The query without its scope prefix, trimmed. */
  text: string;
  scope: SearchScope | typeof RENDERER_ONLY | undefined;
}

const PREFIX_SCOPES: Record<string, ReadQuery['scope']> = {
  '@': 'agents',
  '#': 'channels',
  '>': RENDERER_ONLY,
  '/': RENDERER_ONLY,
};

/** Reads a leading scope prefix (`@ # > /`) unless the caller already chose a scope. */
export function readQuery(q: string, scope: SearchScope | undefined): ReadQuery {
  const trimmed = q.trim();
  if (scope === undefined && isPullQuery(trimmed)) return { text: trimmed, scope: 'projects' };
  if (scope === undefined && exactTaskKey(trimmed)) return { text: trimmed, scope: 'tasks' };
  const prefix = PREFIX_SCOPES[trimmed.charAt(0)];
  if (scope !== undefined || prefix === undefined) return { text: trimmed, scope };
  return { text: trimmed.slice(1).trim(), scope: prefix };
}

/** At most this many tokens reach FTS5 (a 200-char query cannot need more). */
const MAX_TOKENS = 16;

/** Normalised word tokens (accents stripped, lower case), split like `unicode61`. */
export function tokensOf(text: string): string[] {
  return normalize(text)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .slice(0, MAX_TOKENS);
}

/** An FTS5 string literal: the text in double quotes, inner quotes doubled. */
export function ftsString(text: string): string {
  return `"${text.replace(/"/g, '""')}"`;
}

/**
 * Every token as a prefix (`"tok"*`, AND) within `columns` (L25 §5.1 rule 3), or `null` when the
 * text has no word token (only punctuation).
 */
export function prefixQuery(text: string, columns: readonly string[]): string | null {
  const tokens = tokensOf(text);
  if (tokens.length === 0) return null;
  const terms = tokens.map((token) => `${ftsString(token)}*`).join(' AND ');
  return `{${columns.join(' ')}} : (${terms})`;
}

/** `match` within the documents of one kind: both indexes hold the kind as a word (R4508). */
export function ofKind(kind: string, match: string): string {
  return `{kind} : ${ftsString(kind)} AND ${match}`;
}

/** Trigram infix match of the whole title, for 3+ characters (L25 §2.1), else `null`. */
export function trigramQuery(text: string): string | null {
  return [...text].length >= 3 ? `{title} : ${ftsString(text)}` : null;
}

/** The query length the fuzzy threshold compares against (L25 §5.1 rule 3). */
export function queryLength(text: string): number {
  return normalize(text).replace(/\s+/g, '').length;
}
