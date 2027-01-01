/**
 * Layer 2 of the redactor (L03 §5.6): well-known secret shapes, replaced with
 * `[redacted:<pattern>]` whether or not the vault holds the value.
 */

export interface RedactionPattern {
  name: string;
  regex: RegExp;
  /** Text kept before the secret part (capture group 1), e.g. the header name. */
  keepPrefix?: boolean;
}

export const REDACTION_PATTERNS: readonly RedactionPattern[] = [
  {
    name: 'pem',
    regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  },
  {
    name: 'authorization',
    regex: /(\bauthorization\b["']?\s*[:=]\s*["']?)(?:(?:bearer|basic|token)\s+)?[^\s"',;]+/gi,
    keepPrefix: true,
  },
  {
    name: 'userinfo',
    regex: /(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/?#@]+@/gi,
    keepPrefix: true,
  },
  { name: 'github', regex: /\bgithub_pat_[A-Za-z0-9_]{20,}/g },
  { name: 'github', regex: /\bgh[pousr]_[A-Za-z0-9]{20,}/g },
  { name: 'gitlab', regex: /\bglpat-[A-Za-z0-9_-]{20,}/g },
  { name: 'slack', regex: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g },
  { name: 'aws', regex: /\bAKIA[0-9A-Z]{16}\b/g },
  { name: 'api-key', regex: /\bsk-[A-Za-z0-9_-]{16,}/g },
  { name: 'jwt', regex: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g },
];

export interface PatternSpan {
  start: number;
  end: number;
}

/** Spans of every pattern match (for the streaming hold-back). */
export function patternSpans(text: string): PatternSpan[] {
  const spans: PatternSpan[] = [];
  for (const { regex } of REDACTION_PATTERNS) {
    for (const match of text.matchAll(regex)) {
      spans.push({ start: match.index, end: match.index + match[0].length });
    }
  }
  return spans;
}

/** Applies every pattern; returns the text and the number of replacements. */
export function applyPatterns(text: string): { text: string; hits: number } {
  let hits = 0;
  let out = text;
  for (const { name, regex, keepPrefix } of REDACTION_PATTERNS) {
    out = out.replace(regex, (...args: unknown[]) => {
      hits += 1;
      const prefix = keepPrefix && typeof args[1] === 'string' ? args[1] : '';
      const suffix = name === 'userinfo' ? '@' : '';
      return `${prefix}[redacted:${name}]${suffix}`;
    });
  }
  return { text: out, hits };
}

export function matchesPattern(text: string): boolean {
  return REDACTION_PATTERNS.some(({ regex }) => {
    regex.lastIndex = 0;
    const found = regex.test(text);
    regex.lastIndex = 0;
    return found;
  });
}

/** The most a stream holds back for a layer-2 secret that has started but not ended. */
export const PATTERN_HOLD_MAX = 16 * 1024;

const TOKEN_PREFIXES = [
  'eyj',
  'ghp_',
  'gho_',
  'ghu_',
  'ghs_',
  'ghr_',
  'github_pat_',
  'glpat-',
  'xoxa-',
  'xoxb-',
  'xoxp-',
  'xoxr-',
  'xoxs-',
  'sk-',
  'akia',
];

function isTokenChar(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95 || // _
    code === 45 || // -
    code === 46 // .
  );
}

/**
 * Where a layer-2 secret that may still be growing starts in `text` (adv-m3 tools #17): an open
 * `-----BEGIN … PRIVATE KEY-----` block with no END yet, an `Authorization` header on the last
 * line, or a token run reaching the end that holds a known token prefix (`eyJ…` of a JWT,
 * `ghp_`, `sk-`, …). `text.length` when none. Only the last `PATTERN_HOLD_MAX` characters are
 * looked at, so a stream never holds more than that for a pattern; the work is linear.
 */
export function pendingSecretStart(text: string): number {
  const from = Math.max(0, text.length - PATTERN_HOLD_MAX);
  const tail = text.slice(from);
  const lower = tail.toLowerCase();
  let start = tail.length;
  const begin = tail.lastIndexOf('-----BEGIN');
  if (begin >= 0 && !/-----END [A-Z0-9 ]*PRIVATE KEY-----/.test(tail.slice(begin))) {
    start = Math.min(start, begin);
  }
  const auth = lower.lastIndexOf('authorization');
  if (auth >= 0 && !tail.slice(auth).includes('\n')) start = Math.min(start, auth);
  let run = tail.length;
  while (run > 0 && isTokenChar(tail.charCodeAt(run - 1))) run -= 1;
  if (run < tail.length) {
    const word = lower.slice(run);
    const at = Math.min(
      ...TOKEN_PREFIXES.map((p) => word.indexOf(p)).filter((i) => i >= 0),
      Number.POSITIVE_INFINITY,
    );
    if (Number.isFinite(at)) start = Math.min(start, run + at);
  }
  return start === tail.length ? text.length : from + start;
}
