import { inlineToAdf } from './adf-inline';
import type { AdfDocument, AdfNode } from './adf-node';

/** Markdown → ADF, for the descriptions and comments that Jira gets (L17 §5.10.3). */

const FENCE = /^\s{0,3}(`{3,}|~{3,})\s*([\w+#.-]*)\s*$/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const QUOTE = /^ {0,3}> ?/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const DELIMITER = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const DEPTH = 12;

const paragraph = (text: string): AdfNode => {
  const content = inlineToAdf(text);
  return { type: 'paragraph', ...(content.length > 0 ? { content } : {}) };
};

const cellsOf = (line: string): string[] =>
  line
    .trim()
    .replace(/^\|/, '')
    .replace(/(?<!\\)\|$/, '')
    .split(/(?<!\\)\|/)
    .map((cell) => cell.replaceAll('\\|', '|').trim());

function table(rows: readonly string[]): AdfNode {
  const width = Math.max(...rows.map((row) => cellsOf(row).length));
  return {
    type: 'table',
    content: rows.map((row, at) => {
      const cells = cellsOf(row);
      return {
        type: 'tableRow',
        content: Array.from({ length: width }, (_, column) => ({
          type: at === 0 ? 'tableHeader' : 'tableCell',
          content: [paragraph(cells[column] ?? '')],
        })),
      };
    }),
  };
}

const isTable = (lines: readonly string[], at: number) =>
  (lines[at] ?? '').includes('|') &&
  (lines[at + 1] ?? '').includes('-') &&
  DELIMITER.test(lines[at + 1] ?? '') &&
  cellsOf(lines[at + 1] ?? '').length === cellsOf(lines[at] ?? '').length;

const startsBlock = (lines: readonly string[], at: number) => {
  const line = lines[at] ?? '';
  return (
    line.trim() === '' ||
    [FENCE, HEADING, RULE, QUOTE, ITEM].some((pattern) => pattern.test(line)) ||
    isTable(lines, at)
  );
};

type Found = readonly [AdfNode, next: number];

function codeAt(lines: readonly string[], from: number): Found | undefined {
  const fence = FENCE.exec(lines[from] ?? '');
  if (!fence) return undefined;
  const [, marks = '', language = ''] = fence;
  let at = from + 1;
  while (at < lines.length && (lines[at] ?? '').trim() !== marks) at += 1;
  const text = lines.slice(from + 1, at).join('\n');
  const node = {
    type: 'codeBlock',
    ...(language ? { attrs: { language } } : {}),
    ...(text ? { content: [{ type: 'text', text }] } : {}),
  };
  return [node, at + 1];
}

function headingAt(line: string, plain: boolean): AdfNode | undefined {
  const [, signs = '', text = ''] = HEADING.exec(line) ?? [];
  if (text === '') return undefined;
  const node = paragraph(text);
  return plain ? node : { ...node, type: 'heading', attrs: { level: signs.length } };
}

/** What only stands at the top: ADF takes just text, lists and code in a quote or an item. */
function wideAt(lines: readonly string[], from: number, depth: number): Found | undefined {
  const line = lines[from] ?? '';
  if (RULE.test(line)) return [{ type: 'rule' }, from + 1];
  let at = from;
  if (QUOTE.test(line)) {
    while (at < lines.length && QUOTE.test(lines[at] ?? '')) at += 1;
    const inner = lines.slice(from, at).map((quoted) => quoted.replace(QUOTE, ''));
    const content = blocks(inner, true, depth + 1);
    return [{ type: 'blockquote', content: content.length > 0 ? content : [paragraph('')] }, at];
  }
  if (!isTable(lines, from)) return undefined;
  at += 2;
  while (at < lines.length && (lines[at] ?? '').includes('|')) at += 1;
  return [table([line, ...lines.slice(from + 2, at)]), at];
}

function blocks(lines: readonly string[], plain: boolean, depth: number): AdfNode[] {
  const nodes: AdfNode[] = [];
  let at = 0;
  while (at < lines.length) {
    const line = lines[at] ?? '';
    if (line.trim() === '') {
      at += 1;
      continue;
    }
    const heading = headingAt(line, plain);
    const found: Found | undefined =
      codeAt(lines, at) ??
      (heading ? [heading, at + 1] : undefined) ??
      (plain ? undefined : wideAt(lines, at, depth)) ??
      (ITEM.test(line) && depth < DEPTH ? listAt(lines, at, depth) : undefined);
    if (found) {
      nodes.push(found[0]);
      at = found[1];
      continue;
    }
    const text = [line.trim()];
    for (at += 1; at < lines.length && !startsBlock(lines, at); at += 1)
      text.push((lines[at] ?? '').trim());
    nodes.push(paragraph(text.join('\n')));
  }
  return nodes;
}

const insetOf = (line: string) => line.length - line.trimStart().length;

/** The list that starts at `from`, and the line after it. Deeper lines belong to an item. */
function listAt(lines: readonly string[], from: number, depth: number): Found {
  const [, space = '', sign = ''] = ITEM.exec(lines[from] ?? '') ?? [];
  const indent = space.length;
  const ordered = /\d/.test(sign);
  const items: string[][] = [];
  let at = from;
  for (; at < lines.length; at += 1) {
    const line = lines[at] ?? '';
    const item = ITEM.exec(line);
    const current = items.at(-1);
    if (item && insetOf(line) <= indent + 1) {
      if (insetOf(line) < indent || /\d/.test(item[2] ?? '') !== ordered) break;
      items.push([item[3] ?? '']);
    } else if (current && line.trim() === '') {
      const next = lines[at + 1] ?? '';
      const deeper = next.trim() !== '' && insetOf(next) > indent;
      if (!deeper && !ITEM.test(next)) break;
      if (deeper) current.push('');
    } else if (current && insetOf(line) > indent) current.push(line.slice(indent + 2));
    else if (current && !startsBlock(lines, at)) current.push(line);
    else break;
  }
  return [
    {
      type: ordered ? 'orderedList' : 'bulletList',
      ...(ordered ? { attrs: { order: Number.parseInt(sign, 10) } } : {}),
      content: items.map((inner) => {
        const content = blocks(inner, true, depth + 1);
        // An item begins with text.
        if (content[0]?.type !== 'paragraph') content.unshift(paragraph(''));
        return { type: 'listItem', content };
      }),
    },
    at,
  ];
}

export function markdownToAdf(markdown: string): AdfDocument {
  const lines = markdown.replace(/\r\n?/g, '\n').replaceAll('\t', '    ').split('\n');
  return { type: 'doc', version: 1, content: blocks(lines, false, 0) };
}
