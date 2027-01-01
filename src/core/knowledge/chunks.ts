import { createHash } from 'node:crypto';
import Papa from 'papaparse';
// A worker loads this file by its path, and there the index of the kernel cannot be resolved.
import { encode, decode, countTokens } from '../kernel/o200k.ts';
import type { ChunkInput } from '../memory';
const asText = { disallowedSpecial: new Set<string>() };
const tokens = (text: string) => countTokens(text, asText);
export type Format = 'markdown' | 'csv' | 'tsv' | 'code' | 'office';
function table(text: string, format: 'csv' | 'tsv') {
  const rows = Papa.parse<string[]>(text, {
    delimiter: format === 'csv' ? ',' : '\t',
    preview: 2000,
    skipEmptyLines: true,
  }).data;
  const result: string[] = [];
  for (const row of rows) {
    const cells = row.map((s) => s.replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' '));
    result.push('| ' + cells.join(' | ') + ' |');
    if (result.length === 1) result.push('| ' + row.map(() => '---').join(' | ') + ' |');
  }
  return result.join('\n');
}
function* slices(text: string, max: number) {
  const parts = encode(text, asText);
  for (let start = 0; start < parts.length;) {
    let end = Math.min(parts.length, start + max);
    let value = decode(parts.slice(start, end));
    while (end < parts.length && end > start + 4 && value.endsWith('\uFFFD'))
      value = decode(parts.slice(start, --end));
    yield value;
    start = end;
  }
}
function* sentences(text: string) {
  if (tokens(text) <= 600) {
    yield text;
    return;
  }
  for (const sentence of text.split(/(?<=[.?!])\s+/u)) {
    if (tokens(sentence) > 600) yield* slices(sentence, 520);
    else yield sentence;
  }
}
function* fences(body: string, language: string) {
  const marker = '~'.repeat(
    Math.max(3, ...(body.match(/~+/gu) ?? []).slice(0, 8192).map((s) => s.length + 1)),
  );
  const head = marker + language + '\n';
  let part = '';
  for (const paragraph of body.split(/\n\n+/)) {
    const cost = tokens(paragraph);
    if (part && tokens(part) + cost > 720) {
      yield head + part + '\n' + marker;
      part = '';
    }
    if (cost > 720) {
      for (const section of slices(paragraph, 710)) yield head + section + '\n' + marker;
    } else part += (part ? '\n\n' : '') + paragraph;
  }
  if (part) yield head + part + '\n' + marker;
}
interface Unit {
  value: string;
  solid: boolean;
  heading?: string;
}
function* units(markdown: string, format: Format, language: string): Generator<Unit> {
  if (format === 'code') {
    for (const value of fences(markdown, language)) yield { value, solid: true };
    return;
  }
  const stack: string[] = [];
  let code: string[] = [];
  let marker = '',
    rows = 0;
  for (const line of markdown.split(/\r?\n/)) {
    if (marker) {
      if (line.trim().startsWith(marker)) {
        const value = [...code, line].join('\n');
        if (tokens(value) <= 800) yield { value, solid: true };
        else
          for (const value of fences(
            code.slice(1).join('\n'),
            code[0]!.trim().slice(marker.length, 60),
          ))
            yield { value, solid: true };
        code = [];
        marker = '';
      } else code.push(line);
      continue;
    }
    const start = /^\s*([\x60]{3,}|~{3,})/.exec(line);
    if (start) {
      marker = start[1]!;
      code = [line];
      continue;
    }
    const match = /^(#{1,6})\s+(.+)/.exec(line);
    if (match) {
      stack.length = match[1]!.length - 1;
      stack.push(match[2]!.trim().slice(0, 500));
      yield { heading: stack.filter(Boolean).join(' › '), value: '', solid: true };
      continue;
    }
    const row = line.trimStart().startsWith('|');
    if (!row) rows = 0;
    if (!line.trim()) continue;
    if (row) {
      if (++rows <= 2001 && tokens(line) <= 800) yield { value: line, solid: true };
    } else for (const value of sentences(line)) yield { value, solid: false };
  }
  if (marker) yield* units([...code, marker].join('\n'), 'markdown', '');
}
export function chunks(text: string, title: string, format: Format, language = '') {
  const markdown = format === 'csv' || format === 'tsv' ? table(text, format) : text;
  const result: ChunkInput[] = [];
  let headingPath = title.slice(0, 3000),
    current = '',
    cost = 0,
    solid = false;
  function flush(overlap: boolean) {
    if (!current) return;
    const hash = createHash('sha256')
      .update(headingPath + '\n' + current)
      .digest('hex');
    result.push({ headingPath, text: current, tokens: tokens(current), hash });
    current =
      overlap && !solid ? decode(encode(current, asText).slice(-70)).replace(/^\uFFFD/, '') : '';
    cost = tokens(current);
    solid = false;
  }
  for (const unit of units(markdown, format, language)) {
    if (unit.heading) {
      flush(false);
      headingPath = unit.heading;
      continue;
    }
    const size = tokens(unit.value);
    if (current && (cost >= 600 || cost + size + 2 > 800)) flush(!unit.solid && size < 720);
    current += (current ? '\n' : '') + unit.value;
    solid ||= unit.solid;
    cost += size + 1;
  }
  flush(false);
  return result;
}
