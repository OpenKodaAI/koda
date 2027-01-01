import { expect, it } from 'vitest';
import { adfToMarkdown, canonicalMarkdown } from './adf-read';
import { markdownToAdf } from './adf-write';

const text = (value: string, ...marks: object[]) => ({
  type: 'text',
  text: value,
  ...(marks.length ? { marks } : {}),
});
const p = (...content: object[]) => ({ type: 'paragraph', content });
const doc = (...content: object[]) => ({ type: 'doc', version: 1, content });

it('L17 AC 36: a Jira description becomes Markdown, with panels, mentions and tables as text', () => {
  const adf = doc(
    { type: 'heading', attrs: { level: 2 }, content: [text('Steps')] },
    p(
      text('Ask '),
      { type: 'mention', attrs: { id: 'u1', text: '@Ana' } },
      text(' and '),
      text('read this', { type: 'strong' }, { type: 'link', attrs: { href: 'https://x.test/a' } }),
      { type: 'hardBreak' },
      text('then stop'),
    ),
    { type: 'panel', attrs: { panelType: 'info' }, content: [p(text('Careful'))] },
    {
      type: 'orderedList',
      content: [
        {
          type: 'listItem',
          content: [
            p(text('one')),
            { type: 'bulletList', content: [{ type: 'listItem', content: [p(text('deep'))] }] },
          ],
        },
        { type: 'listItem', content: [p(text('two'))] },
      ],
    },
    {
      type: 'table',
      content: [
        {
          type: 'tableRow',
          content: [
            { type: 'tableHeader', attrs: { colspan: 2 }, content: [p(text('Both'))] },
            { type: 'tableHeader', content: [p(text('C'))] },
          ],
        },
        {
          type: 'tableRow',
          content: ['a|b', 'c', 'd'].map((cell) => ({
            type: 'tableCell',
            content: [p(text(cell))],
          })),
        },
      ],
    },
    { type: 'codeBlock', attrs: { language: 'ts' }, content: [text('const a = `b`;')] },
    { type: 'rule' },
    { type: 'somethingNew', content: [p(text('kept'))] },
  );
  expect(adfToMarkdown(adf)).toBe(
    [
      '## Steps',
      'Ask @Ana and [**read this**](https://x.test/a)\nthen stop',
      'Careful',
      '1. one\n  - deep\n2. two',
      '| Both |  | C |\n| --- | --- | --- |\n| a\\|b | c | d |',
      '```ts\nconst a = `b`;\n```',
      '---',
      'kept',
    ].join('\n\n'),
  );
});

it.each([
  ['nothing', ''],
  ['null', null],
  ['a string', 'plain'],
  ['a node without a type', { content: [] }],
])('ADF that is %s has no text', (_name, value) => {
  expect(adfToMarkdown(value)).toBe('');
});

it('ADF that nests without end is cut and does not fail', () => {
  let node: object = p(text('deep'));
  for (let i = 0; i < 3_000; i += 1) node = { type: 'panel', content: [node] };
  expect(adfToMarkdown(doc(node))).toBe('');
});

it('the ADF that Koda sends has no empty text and no block where Jira refuses it', () => {
  const adf = markdownToAdf('> # quoted\n> - x\n\n- \n\n```\n```\n\n****');
  const seen: { type: string; text?: string; parent: string }[] = [];
  const walk = (node: { type: string; text?: string; content?: never[] }, parent: string) => {
    seen.push({ type: node.type, ...(node.text === undefined ? {} : { text: node.text }), parent });
    for (const child of node.content ?? []) walk(child, node.type);
  };
  walk(adf as never, '');
  expect(seen.filter(({ text: value }) => value === '')).toEqual([]);
  expect(seen.filter(({ parent }) => parent === 'blockquote').map(({ type }) => type)).toEqual([
    'paragraph',
    'bulletList',
  ]);
});

it('L17 AC 56: a Markdown table that ADF changes has one canonical form on both sides', () => {
  const mine = '| A | B |\n|:--|--:|\n| *x*  | __y__ |\n\nEnd\\!';
  const back = adfToMarkdown(JSON.parse(JSON.stringify(markdownToAdf(mine))));
  expect(back).not.toBe(mine);
  expect(canonicalMarkdown(back)).toBe(canonicalMarkdown(mine));
});

it('the canonical form does not change when it is made again', () => {
  const parts =
    'a|b c|*|**|_|__|~~|`|```|\n|\n\n|- |1. |  |> |# |[x](https://a.test)|[|]|\\*|---| |é|    |***'
      .split('|')
      .concat('|', '| --- |');
  let seed = 7;
  const next = (max: number) => {
    seed = (seed * 48_271) % 2_147_483_647;
    return seed % max;
  };
  for (let round = 0; round < 6_000; round += 1) {
    const source = Array.from({ length: 1 + next(12) }, () => parts[next(parts.length)]).join('');
    const once = canonicalMarkdown(source);
    expect(canonicalMarkdown(once), JSON.stringify(source)).toBe(once);
    // What Jira would give back for it.
    const back = adfToMarkdown(markdownToAdf(source));
    expect(canonicalMarkdown(back), JSON.stringify(source)).toBe(once);
  }
});
