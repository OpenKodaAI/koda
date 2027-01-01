import type { AdfNode } from './adf-node';

/** The inline half of Markdown ↔ ADF: emphasis, code and links. Everything else is plain text. */

type Mark = NonNullable<AdfNode['marks']>[number];

const LINK = /^!?\[([^\]\n]*)\]\(((?:https?:\/\/|mailto:)[^\s)]+)\)/i;
const PUNCTUATION = /^\\([\\`*_{}[\]()#+\-.!|>~])/;
const WORD = /[\p{L}\p{N}]/u;

/** How far a marker looks for its end. A text of open markers alone must not cost a second. */
const REACH = 2_000;

/** Where the emphasis that `marker` opened ends, or -1. A closer never follows a space. */
function closing(text: string, from: number, marker: string): number {
  const [sign = ''] = marker;
  let at = from;
  const last = Math.min(text.length, from + REACH);
  while (at < last) {
    if (text[at] === '`') {
      const end = text.indexOf('`', at + 1);
      at = end === -1 ? at + 1 : end + 1;
      continue;
    }
    if (text[at] !== sign) {
      at += 1;
      continue;
    }
    let run = 1;
    while (text[at + run] === sign) run += 1;
    const fits = marker.length === 1 ? run % 2 === 1 : run >= marker.length;
    const end = at + run - marker.length;
    const inWord = sign === '_' && WORD.test(text[at + run] ?? '');
    if (fits && end > from && !/\s/.test(text[end - 1] ?? ' ') && !inWord) return end;
    at += run;
  }
  return -1;
}

const MARKERS: readonly (readonly [string, Mark])[] = [
  ['**', { type: 'strong' }],
  ['__', { type: 'strong' }],
  ['~~', { type: 'strike' }],
  ['*', { type: 'em' }],
  ['_', { type: 'em' }],
];

const withMark = (marks: readonly Mark[], mark: Mark): readonly Mark[] =>
  marks.some(({ type }) => type === mark.type) ? marks : [...marks, mark];

/** The emphasis that starts at `at`: its mark, its text and where it ends. */
function emphasis(text: string, at: number) {
  for (const [marker, mark] of MARKERS) {
    const start = at + marker.length;
    if (!text.startsWith(marker, at) || /^\s|^$/.test(text.slice(start, start + 1))) continue;
    if (marker.startsWith('_') && WORD.test(text[at - 1] ?? '')) continue;
    const end = closing(text, start, marker);
    if (end !== -1) return { mark, content: text.slice(start, end), next: end + marker.length };
  }
  return undefined;
}

export function inlineToAdf(text: string, marks: readonly Mark[] = []): AdfNode[] {
  const nodes: AdfNode[] = [];
  let plain = '';
  const flush = () => {
    if (plain !== '')
      nodes.push({ type: 'text', text: plain, ...(marks.length > 0 ? { marks: [...marks] } : {}) });
    plain = '';
  };
  const inside = (content: string, mark: Mark) => {
    flush();
    nodes.push(...inlineToAdf(content, withMark(marks, mark)));
  };
  let at = 0;
  while (at < text.length) {
    const sign = text[at] ?? '';
    if (sign === '\n') {
      flush();
      nodes.push({ type: 'hardBreak' });
      at += 1;
      continue;
    }
    const escaped = sign === '\\' ? PUNCTUATION.exec(text.slice(at, at + 2)) : null;
    if (escaped) {
      plain += escaped[1] ?? '';
      at += 2;
      continue;
    }
    const end = sign === '`' ? text.indexOf('`', at + 1) : -1;
    if (end > at + 1) {
      flush();
      nodes.push({
        type: 'text',
        text: text.slice(at + 1, end).replaceAll('\n', ' '),
        // ADF allows no other mark next to code.
        marks: [...marks.filter(({ type }) => type === 'link'), { type: 'code' }],
      });
      at = end + 1;
      continue;
    }
    const link = sign === '[' || sign === '!' ? LINK.exec(text.slice(at, at + 4_096)) : null;
    if (link) {
      const [all, label = '', href = ''] = link;
      inside(label === '' ? href : label, { type: 'link', attrs: { href } });
      at += all.length;
      continue;
    }
    const found = '*_~'.includes(sign) ? emphasis(text, at) : undefined;
    if (found) {
      inside(found.content, found.mark);
      at = found.next;
      continue;
    }
    plain += sign;
    at += 1;
  }
  flush();
  return nodes;
}

const SIGNS: Readonly<Record<string, string>> = { strong: '**', em: '*', strike: '~~' };
const ORDER = ['link', 'strong', 'em', 'strike'];
const hrefOf = (mark: Mark | undefined) =>
  typeof mark?.attrs?.['href'] === 'string' ? mark.attrs['href'] : '';

interface Piece {
  text: string;
  marks: readonly Mark[];
}

/** Spaces at the edge of a marked text move out of it, because no marker may touch one. */
function pieces(nodes: readonly Piece[]): Piece[] {
  return nodes.flatMap(({ text, marks }) => {
    if (marks.length === 0) return [{ text, marks }];
    const words = text.trim();
    if (words === '') return [{ text, marks: [] }];
    const start = text.indexOf(words);
    return [
      { text: text.slice(0, start), marks: [] },
      { text: words, marks },
      { text: text.slice(start + words.length), marks: [] },
    ].filter((piece) => piece.text !== '');
  });
}

/** Marked texts as Markdown. Neighbours that share a mark share its markers. */
export function inlineToMarkdown(nodes: readonly Piece[]): string {
  let out = '';
  let open: readonly Mark[] = [];
  const to = (marks: readonly Mark[]) => {
    const differs = open.findIndex(
      (mark, at) => mark.type !== marks[at]?.type || hrefOf(mark) !== hrefOf(marks[at]),
    );
    const kept = differs === -1 ? open.length : differs;
    for (const mark of open.slice(kept).reverse())
      out += mark.type === 'link' ? `](${hrefOf(mark)})` : (SIGNS[mark.type] ?? '');
    for (const mark of marks.slice(kept)) out += mark.type === 'link' ? '[' : SIGNS[mark.type];
    open = marks;
  };
  for (const { text, marks } of pieces(nodes)) {
    const known = ORDER.flatMap((type) => marks.find((mark) => mark.type === type) ?? []);
    to(known.filter((mark) => mark.type !== 'link' || hrefOf(mark) !== ''));
    out += marks.some(({ type }) => type === 'code') ? `\`${text.replaceAll('`', "'")}\`` : text;
  }
  to([]);
  return out;
}
