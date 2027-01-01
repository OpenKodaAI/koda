import { normalize } from '@koda/contracts/lib/fuzzy';
import { tokensOf } from './query-text';

/**
 * The snippet of a message hit (L25 §5.1 rule 4): about 120 characters of the body around the
 * first match, with the `[start, end)` ranges of every query token prefix inside it. Matching is
 * on the folded text (accents stripped, lower case, as the FTS tokenizer folds), mapped back to
 * the original characters so the ranges index into the snippet as shown. Pure.
 */

export const SNIPPET_CHARS = 120;
const MAX_RANGES = 32;

interface Folded {
  text: string;
  /** Original index of each folded character. */
  origin: number[];
}

function fold(text: string): Folded {
  let out = '';
  const origin: number[] = [];
  let index = 0;
  for (const char of text) {
    const folded = normalize(char);
    for (let i = 0; i < folded.length; i += 1) origin.push(index);
    out += folded;
    index += char.length;
  }
  return { text: out, origin };
}

function excerpt(body: string, folded: Folded, first: { at: number; length: number } | undefined) {
  const anchor = first ? (folded.origin[first.at] ?? 0) : 0;
  const length = first?.length ?? 0;
  const side = Math.max(0, Math.floor((SNIPPET_CHARS - length) / 2));
  let end = Math.min(body.length, Math.max(0, anchor - side) + SNIPPET_CHARS);
  let start = Math.max(0, end - SNIPPET_CHARS);
  // UTF-16 offsets must leave both halves of any code point together.
  if (/[\uDC00-\uDFFF]/.test(body.charAt(start))) start++;
  if (/[\uD800-\uDBFF]/.test(body.charAt(end - 1))) end--;
  return { start, end, snippet: body.slice(start, end) };
}

const isWordChar = (char: string | undefined) => char !== undefined && /[\p{L}\p{N}]/u.test(char);

/** Starts of `token` in `folded` that begin a word (FTS prefix semantics). */
function wordStarts(folded: string, token: string): number[] {
  const out: number[] = [];
  for (let at = folded.indexOf(token); at >= 0; at = folded.indexOf(token, at + 1)) {
    if (!isWordChar(folded[at - 1])) out.push(at);
  }
  return out;
}

export function snippetOf(
  body: string,
  query: string,
): { snippet: string; ranges: [number, number][] } {
  const tokens = tokensOf(query);
  const folded = fold(body);
  const matches = tokens
    .flatMap((token) => wordStarts(folded.text, token).map((at) => ({ at, length: token.length })))
    .sort((a, b) => a.at - b.at);
  const { start, end, snippet } = excerpt(body, folded, matches[0]);
  const ranges: [number, number][] = [];
  for (const match of matches) {
    if (ranges.length >= MAX_RANGES) break;
    const from = folded.origin[match.at];
    const to = folded.origin[match.at + match.length] ?? body.length;
    if (from === undefined || from < start || to > end) continue;
    const range: [number, number] = [from - start, to - start];
    const previous = ranges.at(-1);
    if (previous && range[0] < previous[1]) continue;
    ranges.push(range);
  }
  return { snippet, ranges };
}
