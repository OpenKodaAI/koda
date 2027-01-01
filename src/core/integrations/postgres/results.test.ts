import { it, expect } from 'vitest';
import { Results } from './results';
it.each([999, 1000, 1001, 3111])(
  'L16 AC 28 caps %i rows with exact omissions and duplicate names',
  (n) => {
    const rows = new Results((v) => v);
    rows.add(
      ['a', 'a'],
      Array.from({ length: n }, () => ['é', null]),
    );
    expect(rows.finish(n)).toMatchObject({
      columns: ['a', 'a'],
      rows: Array.from({ length: Math.min(n, 1000) }, () => ['é', null]),
      omitted: Math.max(n - 1000, 0),
      rowCount: n,
    });
  },
);
it('L16 AC 28 includes escaped Unicode, columns and metadata in exactly one MiB', () => {
  const size = (result: unknown) => Buffer.byteLength(JSON.stringify(result));
  function result(n: number) {
    const rows = new Results((v) => v);
    rows.add(['ü'], [['"\\亜' + 'x'.repeat(n)]]);
    return rows.finish(1);
  }
  const remaining = 1048576 - size(result(0));
  expect(size(result(remaining))).toBe(1048576);
  expect(result(remaining + 1)).toMatchObject({ rows: [], omitted: 1 });
});
it('L16 AC 28 counts oversized rows, redacts names and drops the suffix', () => {
  const rows = new Results((v) => v.replaceAll('secret', '...'));
  rows.add(['secret'], [['secret'], ['x'.repeat(1048577)], ['tail']]);
  expect(rows.finish(null)).toEqual({
    columns: ['...'],
    rows: [['...']],
    omitted: 2,
    rowCount: null,
  });
});
