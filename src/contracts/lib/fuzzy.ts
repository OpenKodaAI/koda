/**
 * The shared fuzzy scorer (L25 §5.1, §9): the Core re-scores search candidates with it and the
 * renderer ranks its local commands and settings with it, so both agree on scores and highlight
 * ranges. Pure and import-free (moved from `renderer/src/features/search/lib/fuzzy.ts`, which is
 * removed when the search store migrates to `search.query`).
 */

/** Half-open [start, end) character range inside the matched text. */
export type MatchRange = [start: number, end: number];

export interface FuzzyMatch {
  /** Higher is better. Only comparable between results for the same query. */
  score: number;
  /** Matched characters of the text, merged into contiguous runs. */
  ranges: MatchRange[];
}

const WORD_START_BONUS = 4;
const FIRST_CHAR_BONUS = 2;
const CONSECUTIVE_BONUS = 5;
const GAP_PENALTY = 2;
const LEADING_PENALTY = 0.15;
const PREFIX_BONUS = 4;

const isAlphaNumeric = (char: string | undefined) => !!char && /[\p{L}\p{N}]/u.test(char);
const isUpper = (char: string) => char !== char.toLowerCase() && char === char.toUpperCase();

function isWordStart(text: string, index: number): boolean {
  if (index === 0) return true;
  const prev = text[index - 1]!;
  const current = text[index]!;
  if (!isAlphaNumeric(prev)) return true;
  return isUpper(current) && !isUpper(prev);
}

/** Strips accents so "configuracoes" finds "Configurações". */
export function normalize(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

/** Merges sorted character indices into contiguous ranges. */
export function toRanges(indices: number[]): MatchRange[] {
  const ranges: MatchRange[] = [];
  for (const index of indices) {
    const last = ranges.at(-1);
    if (last && last[1] === index) last[1] = index + 1;
    else ranges.push([index, index + 1]);
  }
  return ranges;
}

/**
 * Subsequence fuzzy match with the best-scoring alignment (dynamic programming, O(query × text)).
 * Rewards word starts and consecutive runs, penalises gaps and late starts. Whitespace in the query
 * is ignored, so "pay saf" matches "Pay button … Safari". Returns null when the query does not match.
 */
export function fuzzyMatch(query: string, text: string): FuzzyMatch | null {
  const q = normalize(query).replace(/\s+/g, '');
  if (!q) return { score: 0, ranges: [] };
  const t = normalize(text);
  // NFD normalisation can change length for some scripts; fall back to plain lowercase then.
  const haystack = t.length === text.length ? t : text.toLowerCase();
  const m = q.length;
  const n = haystack.length;
  if (m > n) return null;

  // Row i of both tables starts at i * n. One table for all rows: a search scores hundreds of titles.
  const score = new Float64Array(m * n).fill(-Infinity);
  const from = new Int32Array(m * n).fill(-1);
  const own = new Float64Array(n);
  for (let j = 0; j < n; j++)
    if (q.includes(haystack[j]!))
      own[j] = 1 + (isWordStart(text, j) ? WORD_START_BONUS : 0) + (j === 0 ? FIRST_CHAR_BONUS : 0);
  for (let i = 0; i < m; i++) {
    const row = i * n;
    const prev = row - n;
    let bestPrev = -Infinity;
    let bestPrevIndex = -1;
    for (let j = i; j < n; j++) {
      if (i > 0 && j >= 2 && score[prev + j - 2]! > bestPrev) {
        bestPrev = score[prev + j - 2]!;
        bestPrevIndex = j - 2;
      }
      if (haystack[j] !== q[i]) continue;
      if (i === 0) {
        score[j] = own[j]! - Math.min(j, 20) * LEADING_PENALTY;
        continue;
      }
      const consecutive = j >= 1 ? score[prev + j - 1]! + CONSECUTIVE_BONUS : -Infinity;
      const gapped = bestPrev - GAP_PENALTY;
      if (consecutive === -Infinity && gapped === -Infinity) continue;
      if (consecutive >= gapped) {
        score[row + j] = own[j]! + consecutive;
        from[row + j] = j - 1;
      } else {
        score[row + j] = own[j]! + gapped;
        from[row + j] = bestPrevIndex;
      }
    }
  }

  const last = (m - 1) * n;
  let end = -1;
  let best = -Infinity;
  for (let j = 0; j < n; j++) {
    if (score[last + j]! > best) {
      best = score[last + j]!;
      end = j;
    }
  }
  if (end < 0) return null;

  const indices: number[] = [];
  for (let i = m - 1, j = end; i >= 0 && j >= 0; i--) {
    indices.push(j);
    j = from[i * n + j]!;
  }
  indices.reverse();

  const prefix = haystack.startsWith(q) ? PREFIX_BONUS : 0;
  return { score: best + prefix - n * 0.01, ranges: toRanges(indices) };
}

/**
 * Strict match for secondary text (subtitles, keywords): every query word must start a word of the
 * text. Fuzzy matching there would surface nearly everything for short queries.
 */
export function wordPrefixMatch(query: string, text: string): number | null {
  const tokens = normalize(query).split(/\s+/).filter(Boolean);
  if (!tokens.length) return null;
  const words = normalize(text)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  for (const token of tokens) {
    const bare = token.replace(/^[^\p{L}\p{N}]+/u, '');
    if (!bare || !words.some((word) => word.startsWith(bare))) return null;
  }
  return tokens.join('').length;
}

export interface TextSegment {
  text: string;
  match: boolean;
}

/** Splits text into matched / unmatched segments for highlighting. */
export function splitByRanges(text: string, ranges: MatchRange[]): TextSegment[] {
  const segments: TextSegment[] = [];
  let cursor = 0;
  for (const [start, end] of ranges) {
    if (start > cursor) segments.push({ text: text.slice(cursor, start), match: false });
    segments.push({ text: text.slice(start, end), match: true });
    cursor = end;
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor), match: false });
  return segments;
}
