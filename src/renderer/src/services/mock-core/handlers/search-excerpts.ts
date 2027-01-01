import { normalize, wordPrefixMatch } from '@koda/contracts/lib/fuzzy';
import type { MockContext } from './types';
import type { ArtifactRow } from '../context/artifact-library';
import { textOf } from './messages';

const MAX_EXCERPT = 120;
const INDEX_BYTES = 32_768;
export function searchableText(row: ArtifactRow) {
  if (row.item.type !== 'markdown' && row.item.type !== 'code') return '';
  const version = row.versions.find((v) => v.version === row.item.currentVersion);
  return version?.bytes ? new TextDecoder().decode(version.bytes.subarray(0, INDEX_BYTES)) : '';
}

export function messageMatches(ctx: MockContext, conversationId: string, query: string) {
  const rows = ctx.sim.sessions.log(conversationId).messages;
  for (let n = rows.length - 1; n >= 0; n--) {
    const row = rows[n]!;
    if (row.message.status === 'deleted' || row.message.status === 'superseded') continue;
    const body = textOf(row);
    if (body && wordPrefixMatch(query, body) !== null) return { body, message: row.message };
  }
  return undefined;
}

function prefixLength(word: string, prefix: string) {
  let text = '',
    offset = 0;
  for (const point of word) {
    text += normalize(point);
    offset += point.length;
    if (text.length >= prefix.length) return offset;
  }
  return offset;
}

function wordRanges(text: string, tokens: string[]) {
  const ranges: [number, number][] = [];
  for (const match of text.matchAll(/[\p{N}\p{L}][\p{N}\p{L}\p{M}]*/gu)) {
    const word = normalize(match[0]);
    const prefix = tokens.find((t) => word.startsWith(t));
    if (prefix) ranges.push([match.index, match.index + prefixLength(match[0], prefix)]);
    if (ranges.length >= 32) break;
  }
  return ranges;
}

// Offsets in a JavaScript string are UTF-16. Do not split a surrogate pair
// when trimming long messages on either side of the first matched word.
export function excerpt(text: string | undefined, query: string, subtitle: boolean) {
  if (!text) return {};
  const tokens = normalize(query)
    .split(/[^\p{N}\p{L}]+/u)
    .filter(Boolean)
    .slice(0, 16);
  const ranges = wordRanges(text, tokens);
  const first = ranges[0];
  if (!first) return {};
  const anchor = Math.floor((first[0] + first[1]) / 2);
  let end = Math.min(text.length, Math.max(MAX_EXCERPT, anchor + MAX_EXCERPT / 2));
  let start = Math.max(0, end - MAX_EXCERPT);
  if (/[\uDC00-\uDFFF]/.test(text.charAt(start))) start++;
  if (/[\uD800-\uDBFF]/.test(text.charAt(end - 1))) end--;
  const snippet = text.slice(start, end);
  const snippetRanges = ranges
    .filter(([a, b]) => a >= start && b <= end)
    .map(([a, b]) => [a - start, b - start]);
  return { snippet, snippetRanges, ...(subtitle ? { subtitle: { raw: snippet } } : {}) };
}
