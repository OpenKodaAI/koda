import { Buffer } from 'node:buffer';
import type { SecretKind } from '@koda/contracts/entities/vault';
import { AhoCorasick, selectNonOverlapping } from './aho-corasick';
import { primableValues } from './login-value';
import {
  applyPatterns,
  matchesPattern,
  patternSpans,
  pendingSecretStart,
} from './redaction-patterns';
import type { RedactResult, RedactorStream, SecretRedactor } from './ports';

/**
 * The redactor (L03 §5.6). Layer 1: an Aho-Corasick automaton over every known value of 8+
 * characters and its base64, URL-encoded and JSON forms, replaced by `[secret:<label>]`. Layer 2: token
 * patterns (`redaction-patterns.ts`). Values live only inside this object; it is not a boundary
 * (§5.4, §5.5 are), only a second layer.
 */

/** Values shorter than this are not primed (too many false hits). */
export const MIN_PRIMED_LENGTH = 8;
/** Stream hold-back floor, so layer-2 tokens split across chunks are caught too. */
const MIN_HOLD_BACK = 256;
const MAX_DEPTH = 8;
/** What stands for a subtree deeper than `MAX_DEPTH` (review M1 #17). */
const TRUNCATED = '[truncated]';

interface Entry {
  label: string;
  values: string[];
}

interface Needle {
  text: string;
  label: string;
}

/** The value and the encoded forms a tool might print instead. */
function forms(value: string): string[] {
  const out = new Set([value]);
  const utf8 = Buffer.from(value, 'utf8');
  out.add(utf8.toString('base64').replace(/=+$/, ''));
  out.add(utf8.toString('base64url'));
  out.add(encodeURIComponent(value));
  // Callers check arguments and results as the text of JSON, where a quote is `\"`.
  out.add(JSON.stringify(value).slice(1, -1));
  return [...out].filter((v) => v.length >= MIN_PRIMED_LENGTH);
}

/** `[secret:<label>]` with the label made safe to sit inside brackets and inside of JSON. */
function marker(label: string): string {
  return `[secret:${label.replace(/[[\]\p{Cc}"\\]/gu, ' ').slice(0, 80)}]`;
}

export function createRedactor(): SecretRedactor {
  const entries = new Map<string, Entry>();
  let needles: Needle[] = [];
  let automaton: AhoCorasick | null = null;
  let longest = 0;

  const invalidate = () => {
    automaton = null;
  };

  const build = (): AhoCorasick => {
    if (automaton) return automaton;
    needles = [];
    for (const entry of entries.values()) {
      for (const value of entry.values) {
        for (const form of forms(value)) needles.push({ text: form, label: entry.label });
      }
    }
    longest = needles.reduce((max, n) => Math.max(max, n.text.length), 0);
    automaton = new AhoCorasick(needles.map((n) => n.text));
    return automaton;
  };

  const exactMatches = (text: string) => selectNonOverlapping(build().findAll(text));

  const redactExact = (text: string): RedactResult => {
    const matches = exactMatches(text);
    if (matches.length === 0) return { text, hits: 0 };
    let out = '';
    let cursor = 0;
    for (const match of matches) {
      out += text.slice(cursor, match.start) + marker(needles[match.pattern]?.label ?? 'secret');
      cursor = match.end;
    }
    return { text: out + text.slice(cursor), hits: matches.length };
  };

  const redact = (text: string): RedactResult => {
    const exact = redactExact(text);
    const patterns = applyPatterns(exact.text);
    return { text: patterns.text, hits: exact.hits + patterns.hits };
  };

  /** Strings and object keys redacted; a subtree past `MAX_DEPTH` is cut, never passed through. */
  const redactDeep = (value: unknown, depth: number): unknown => {
    if (typeof value === 'string') return redact(value).text;
    if (typeof value !== 'object' || value === null) return value;
    if (depth > MAX_DEPTH) return TRUNCATED;
    if (Array.isArray(value)) return value.map((v) => redactDeep(v, depth + 1));
    if (value instanceof Error) {
      return { name: value.name, message: redact(value.message).text };
    }
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [redact(k).text, redactDeep(v, depth + 1)]),
    );
  };

  const set = (key: string, label: string, values: readonly string[]) => {
    const kept = values.filter((v) => v.length >= MIN_PRIMED_LENGTH);
    if (kept.length === 0) entries.delete(key);
    else entries.set(key, { label, values: kept });
    invalidate();
  };

  const holdBack = (): number => {
    build();
    return Math.max(longest, MIN_HOLD_BACK) - 1;
  };

  const stream = (): RedactorStream => {
    let carry = '';
    return {
      push(chunk) {
        const buffer = carry + chunk;
        let cut = Math.max(0, buffer.length - holdBack());
        const spans = [...exactMatches(buffer), ...patternSpans(buffer)].sort(
          (a, b) => b.start - a.start,
        );
        for (const span of spans) {
          if (span.start < cut && span.end > cut) cut = span.start;
        }
        // A layer-2 secret longer than the hold-back (a long JWT, a PEM block split across
        // chunks) is held from where it starts, up to 16 KiB (adv-m3 tools #17).
        cut = Math.min(cut, pendingSecretStart(buffer));
        carry = buffer.slice(cut);
        return redact(buffer.slice(0, cut)).text;
      },
      end() {
        const rest = redact(carry).text;
        carry = '';
        return rest;
      },
    };
  };

  return {
    redact,
    redactValue: <T>(value: T) => redactDeep(value, 0) as T,
    stream,
    containsSecret: (text) => build().findAll(text, 1).length > 0 || matchesPattern(text),
    prime: (scopeId, values, label = 'secret') => set(`scope:${scopeId}`, label, values),
    release: (scopeId) => set(`scope:${scopeId}`, '', []),
    addSecret: (secretId, label, kind: SecretKind, value) =>
      set(`sec:${secretId}`, label, primableValues(kind, value)),
    removeSecret: (secretId) => set(`sec:${secretId}`, '', []),
    maxSecretLength: () => {
      build();
      return longest;
    },
  };
}
