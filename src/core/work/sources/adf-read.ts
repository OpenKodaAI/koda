import { inlineToMarkdown } from './adf-inline';
import { childrenOf, readNode, type ReadNode } from './adf-node';
import { markdownToAdf } from './adf-write';

/** ADF → Markdown (L17 §5.10.3). Tables, panels and mentions stay readable as text. */

const DEPTH = 40;

const attribute = (node: ReadNode, name: string): string => {
  const value = node.attrs?.[name];
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
};

function dateOf(node: ReadNode): string {
  const at = Number(attribute(node, 'timestamp'));
  return Number.isFinite(at) && Math.abs(at) < 8e15 ? new Date(at).toISOString().slice(0, 10) : '';
}

const INLINE: Readonly<Record<string, (node: ReadNode) => string>> = {
  text: (node) => node.text ?? '',
  hardBreak: () => '\n',
  mention: (node) => attribute(node, 'text') || `@${attribute(node, 'id')}`,
  emoji: (node) => attribute(node, 'text') || attribute(node, 'shortName'),
  inlineCard: (node) => attribute(node, 'url'),
  date: dateOf,
  status: (node) => attribute(node, 'text'),
  inlineExtension: () => '',
  mediaInline: () => '',
};

const inline = (nodes: readonly ReadNode[]): string =>
  inlineToMarkdown(
    nodes
      .map((node) => ({
        text: INLINE[node.type]?.(node) ?? '',
        marks: node.type === 'text' ? (node.marks ?? []) : [],
      }))
      .filter(({ text }) => text !== ''),
  )
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .trim();

const spans = (cell: ReadNode) =>
  Math.min(20, Math.max(1, Number(attribute(cell, 'colspan')) || 1));

/** A merged cell keeps its text in its first column. */
function table(node: ReadNode, depth: number): string {
  const rows = childrenOf(node).map((row) =>
    childrenOf(row).flatMap((cell) => [
      blocks(childrenOf(cell), depth + 1)
        .replace(/\s*\n+\s*/g, ' ')
        .replaceAll('|', '\\|'),
      ...Array.from({ length: spans(cell) - 1 }, () => ''),
    ]),
  );
  if (rows.length === 0) return '';
  const width = Math.max(1, ...rows.map((row) => row.length));
  const line = (cells: readonly string[]) =>
    `| ${Array.from({ length: width }, (_, at) => cells[at] ?? '').join(' | ')} |`;
  const [head = [], ...body] = rows;
  return [line(head), line(Array.from({ length: width }, () => '---')), ...body.map(line)].join(
    '\n',
  );
}

const indented = (text: string) => text.replace(/\n(?=[^\n])/g, '\n  ');

function list(node: ReadNode, depth: number): string {
  if (depth > DEPTH) return '';
  const first = Number(attribute(node, 'order')) || 1;
  const signOf = (item: ReadNode, at: number) =>
    node.type === 'orderedList'
      ? `${(first + at).toString()}. `
      : item.type === 'taskItem'
        ? `- [${attribute(item, 'state') === 'DONE' ? 'x' : ' '}] `
        : '- ';
  return childrenOf(node)
    .map((item, at) =>
      item.type.endsWith('List')
        ? indented(`  ${list(item, depth + 1)}`)
        : `${signOf(item, at)}${indented(blocks(childrenOf(item), depth + 1, true))}`.trimEnd(),
    )
    .join('\n');
}

function code(node: ReadNode): string {
  const text = childrenOf(node)
    .map((child) => child.text ?? '')
    .join('');
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map(([run]) => run.length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}${attribute(node, 'language')}\n${text}${text ? '\n' : ''}${fence}`;
}

function block(node: ReadNode, depth: number): string {
  const children = childrenOf(node);
  switch (node.type) {
    case 'paragraph':
      return inline(children);
    case 'heading': {
      const text = inline(children).replaceAll('\n', ' ');
      const level = Math.min(6, Math.max(1, Number(attribute(node, 'level')) || 1));
      return text && `${'#'.repeat(level)} ${text}`;
    }
    case 'codeBlock':
      return code(node);
    case 'rule':
      return '---';
    case 'blockquote':
      return blocks(children, depth)
        .split('\n')
        .map((line) => `> ${line}`.trimEnd())
        .join('\n');
    case 'bulletList':
    case 'orderedList':
    case 'taskList':
    case 'decisionList':
      return list(node, depth);
    case 'table':
      return table(node, depth);
    case 'expand':
    case 'nestedExpand':
      return [attribute(node, 'title'), blocks(children, depth)].filter(Boolean).join('\n\n');
    case 'blockCard':
    case 'embedCard':
      return attribute(node, 'url');
    case 'media':
      return attribute(node, 'alt');
    default:
      return blocks(children, depth);
  }
}

/** `tight`: a list right below the text of an item stays next to it. */
function blocks(nodes: readonly ReadNode[], depth: number, tight = false): string {
  if (depth > DEPTH) return '';
  let out = '';
  let line: ReadNode[] = [];
  const add = (text: string, close: boolean) => {
    if (text) out += out ? `${close ? '\n' : '\n\n'}${text}` : text;
  };
  const flush = () => {
    if (line.length > 0) add(inline(line), false);
    line = [];
  };
  for (const node of nodes) {
    if (node.type in INLINE) line.push(node);
    else {
      flush();
      add(block(node, depth + 1), tight && node.type.endsWith('List'));
    }
  }
  flush();
  return out;
}

export function adfToMarkdown(value: unknown): string {
  const node = readNode(value);
  return node ? blocks(childrenOf(node), 0).trim() : '';
}

/**
 * The form both sides are compared in. A pushed text and what Jira gives back for it have the same
 * one, although the conversion loses things.
 */
export function canonicalMarkdown(markdown: string): string {
  let text = markdown;
  // What the first pass loses can uncover a marker, so it goes on until nothing changes.
  for (let pass = 0; pass < 100; pass += 1) {
    const next = adfToMarkdown(markdownToAdf(text));
    if (next === text) break;
    text = next;
  }
  return text;
}
