import { it } from 'vitest';
import { parseDiff } from '../../src/core/code/projects/diff';
import { parseStats, parseStatus } from '../../src/core/code/projects/parse-status';
import { hunks as forgeHunks, patchesOf } from '../../src/core/forge/diff';
import { FakeClock } from '../../src/core/kernel';
import { answerLater, answerOf, expect, fc, holds, textWith } from './support';

/** What Git prints for a machine: `status --porcelain=v2 -z`, `diff --numstat -z`, patches (L20). */

const clock = new FakeClock();
const path = textWith(['/', ' ', '\t', '\n', '"', '.ts', '-', '→'], 6).filter(
  (text) => text !== '' && !text.includes('\0'),
);
const flags = fc.constantFrom('.', 'M', 'T', 'A', 'D', 'R', 'C');
const OBJECT = '0'.repeat(40);
const STATUS = { A: 'added', D: 'deleted', R: 'renamed' } as Record<string, string>;

const changed = fc.record({ kind: fc.constant('1' as const), x: flags, y: flags, path });
const renamed = fc.record({
  kind: fc.constant('2' as const),
  x: flags,
  y: flags,
  path,
  from: path,
});
const plain = fc.record({ kind: fc.constantFrom('u' as const, '?' as const, '!' as const), path });
type Entry =
  typeof changed | typeof renamed | typeof plain extends fc.Arbitrary<infer T> ? T : never;

function printed(entry: Entry): string {
  const modes = `N... 100644 100644 100644`;
  switch (entry.kind) {
    case '1':
      return `1 ${entry.x}${entry.y} ${modes} ${OBJECT} ${OBJECT} ${entry.path}`;
    case '2':
      return `2 ${entry.x}${entry.y} ${modes} ${OBJECT} ${OBJECT} R100 ${entry.path}\0${entry.from}`;
    case 'u':
      return `u UU ${modes} 100644 ${OBJECT} ${OBJECT} ${OBJECT} ${entry.path}`;
    default:
      return `${entry.kind} ${entry.path}`;
  }
}
function read(entry: Entry): unknown[] {
  switch (entry.kind) {
    case '!':
      return [];
    case '?':
      return [{ path: entry.path, status: 'untracked', staged: false }];
    case 'u':
      return [{ path: entry.path, status: 'conflicted', staged: false }];
    default:
      return [entry.x, entry.y].flatMap((flag, at) =>
        flag === '.'
          ? []
          : [
              {
                path: entry.path,
                status: STATUS[flag] ?? 'modified',
                staged: at === 0,
                ...(entry.kind === '2' ? { previousPath: entry.from } : {}),
              },
            ],
      );
  }
}

it('git status: every entry comes back, whatever is in its name', async () => {
  await holds(
    fc.asyncProperty(
      fc.array(fc.oneof(changed, renamed, plain), { maxLength: 8 }),
      fc.nat(99),
      fc.nat(99),
      async (entries, ahead, behind) => {
        const text = [`# branch.head main`, `# branch.ab +${ahead} -${behind}`]
          .concat(entries.map(printed))
          .map((record) => record + '\0')
          .join('');
        const status = await parseStatus(clock, text);
        expect(status).toMatchObject({ branch: 'main', ahead, behind, upstream: true });
        expect(status.ignored).toEqual(entries.filter((e) => e.kind === '!').map((e) => e.path));
        expect(status.changes).toHaveLength(entries.flatMap(read).length);
        expect(status.changes).toMatchObject(entries.flatMap(read));
      },
    ),
  );
});

it('git diff --numstat: every count comes back, also of a renamed and of a binary file', async () => {
  const count = fc.option(fc.nat(9_999), { nil: undefined });
  const row = fc.record({ path, from: fc.option(path, { nil: undefined }), added: count });
  await holds(
    fc.asyncProperty(fc.uniqueArray(row, { selector: (one) => one.path }), async (rows) => {
      const text = rows
        .map(({ path: name, from, added }) => {
          const counts = `${added ?? '-'}\t${added ?? '-'}\t`;
          return from === undefined ? `${counts}${name}\0` : `${counts}\0${from}\0${name}\0`;
        })
        .join('');
      expect(await parseStats(clock, text)).toEqual(
        rows.map(({ path: name, added = 0 }) => [name, { added, removed: added }]),
      );
    }),
  );
});

it('git status and numstat: any text is read or refused with a code', async () => {
  const text = textWith(['\0', '\t', ' ', '1 ', '2 ', 'u ', '? ', '! ', '# branch.ab ', '-', '\n']);
  await holds(
    fc.asyncProperty(text, async (data) => {
      for (const parse of [parseStatus, parseStats]) {
        const answer = await answerLater<unknown>(() => parse(clock, data));
        if ('code' in answer) expect(answer.code).toBe('core.internal');
      }
    }),
  );
});

/** A line of a file. Git ends one at `\n` alone. */
const content = textWith(
  [
    'Binary files ',
    'diff --git ',
    '\r',
    '\u2028',
    '@@ -1 +1 @@',
    '+',
    '-',
    ' ',
    '\\',
    '\t',
    'GIT binary patch',
  ],
  5,
).filter((text) => !text.includes('\n'));
const line = fc.record({
  kind: fc.constantFrom('add' as const, 'del' as const, 'context' as const),
  content,
});
const SIGN = { add: '+', del: '-', context: ' ' };
const change = { path: 'a.ts', status: 'modified' as const, staged: false, added: 0, removed: 0 };

it('git diff: every line of a hunk comes back with its number', async () => {
  const hunk = fc.record({
    left: fc.integer({ min: 1, max: 9_999 }),
    right: fc.integer({ min: 1, max: 9_999 }),
    lines: fc.array(line, { minLength: 1, maxLength: 8 }),
  });
  await holds(
    fc.property(fc.array(hunk, { minLength: 1, maxLength: 4 }), (hunks) => {
      const patch = [
        'diff --git a/a.ts b/a.ts',
        '--- a/a.ts',
        '+++ b/a.ts',
        ...hunks.flatMap(({ left, right, lines }) => [
          `@@ -${left},9 +${right},9 @@ run()`,
          ...lines.map((one) => SIGN[one.kind] + one.content),
        ]),
        '\\ No newline at end of file',
      ].join('\n');
      const { binary, truncated, hunks: found, added, removed } = parseDiff(change, patch);
      expect({ binary, truncated }).toEqual({ binary: false, truncated: false });
      const all = hunks.flatMap((one) => one.lines);
      expect({ added, removed }).toEqual({
        added: all.filter((one) => one.kind === 'add').length,
        removed: all.filter((one) => one.kind === 'del').length,
      });
      expect(found.map((one) => one.lines)).toEqual(
        hunks.map(({ left, right, lines }) =>
          lines.map((one) => ({
            ...one,
            ...(one.kind === 'add' ? {} : { oldNumber: left++ }),
            ...(one.kind === 'del' ? {} : { newNumber: right++ }),
          })),
        ),
      );
    }),
  );
});

it('git diff: any text is read or refused with a code', async () => {
  const text = textWith(['\n', '@@ ', '@@ -1,2 +3 @@', '+', '-', ' ', 'Binary files ', '\r', '\0']);
  await holds(
    fc.property(text, (data) => {
      const answer = answerOf(() => parseDiff(change, data));
      if ('code' in answer) expect(answer.code).toBe('core.internal');
    }),
  );
});

it('git diff of a forge: a patch of many files is cut at the files and at nothing in them', async () => {
  const file = fc.array(line, { minLength: 1, maxLength: 6 });
  await holds(
    fc.property(fc.array(file, { maxLength: 5 }), (files) => {
      const patch = files
        .map((lines, at) =>
          [
            `diff --git a/${at}.ts b/${at}.ts`,
            '@@ -1,9 +1,9 @@',
            ...lines.map((one) => SIGN[one.kind] + one.content),
            '',
          ].join('\n'),
        )
        .join('');
      const found = patchesOf(patch);
      expect(found.map((one) => one.split('\n')[0])).toEqual(
        files.map((_, at) => `a/${at}.ts b/${at}.ts`),
      );
      expect(
        found.map((one) =>
          forgeHunks(one).flatMap((hunk) =>
            hunk.lines.map(({ kind, content: text }) => ({ kind, content: text })),
          ),
        ),
      ).toEqual(files);
    }),
  );
});
