import { expect, it } from 'vitest';
import { matches, parseFilter } from './filter';

const pull = (labels: string[], author: string, base: string) => ({
  action: 'labeled',
  pull_request: {
    number: 7,
    user: { login: author },
    labels: labels.map((name) => ({ name })),
    base: { ref: base },
    head: { ref: 'fix/tides' },
  },
  repository: { full_name: 'koda/harbour' },
});

const FILTER = 'label:bug !author:dependabot /pull_request/base/ref:main';
it.each([
  ['every clause holds', pull(['bug'], 'ada', 'main'), true],
  ['one of several labels', pull(['docs', 'Bug'], 'ada', 'main'), true],
  ['another label', pull(['docs'], 'ada', 'main'), false],
  ['no label', pull([], 'ada', 'main'), false],
  ['the excluded author', pull(['bug'], 'Dependabot', 'main'), false],
  ['another base', pull(['bug'], 'ada', 'develop'), false],
  ['a longer base', pull(['bug'], 'ada', 'main-2'), false],
  ['an empty body', {}, false],
])('L18 AC 14: %s', (_name, payload, expected) => {
  expect(matches(parseFilter(FILTER), { payload })).toBe(expected);
});

it.each<[string, unknown, boolean]>([
  ['', {}, true],
  ['branch:fix/*', pull([], 'a', 'b'), true],
  ['branch:release/*', { ref: 'refs/heads/release/1' }, true],
  ['label:"needs review"', pull(['Needs Review'], 'a', 'b'), true],
  ['repo:*/harbour', pull([], 'a', 'b'), true],
  ['/a~1b/0:x', { 'a/b': ['x'] }, true],
  ['/tags:b', { tags: ['a', 'b'] }, true],
  ['!/tags:b', { tags: ['a', 'b'] }, false],
  ['/count:3', { count: 3 }, true],
  ['/ok:true', { ok: true }, true],
  ['/gone:null', { gone: null }, true],
  ['!/gone:x', {}, true],
  ['/v:1.2', { v: '1x2' }, false],
  ['/__proto__/polluted:*', {}, false],
])('L18 §5.6: %s', (text, payload, expected) => {
  expect(matches(parseFilter(text), { payload })).toBe(expected);
});

it('L18 §5.6: the names of a normalised event come from its fields only', () => {
  const subject = {
    payload: { action: 'closed' },
    fields: { action: 'opened', label: ['a', 'b'] },
  };
  expect(matches(parseFilter('action:opened label:b'), subject)).toBe(true);
  expect(matches(parseFilter('status:open'), { ...subject, payload: { status: 'open' } })).toBe(
    false,
  );
});

it.each([
  ['label', 1],
  ['label bug', 1],
  ['label:bug nope:x', 11],
  ['label:', 7],
  ['label:"bug', 7],
  ['label:"a"b', 10],
  ['label:a"b', 8],
  ['! label:a', 2],
  ['/a~2:x', 1],
  [Array.from({ length: 11 }, () => 'label:a').join(' '), 81],
  ['x'.repeat(513), 513],
])('L18 §5.6: refuses "%s" at column %i', (text, column) => {
  try {
    parseFilter(text);
    expect.unreachable();
  } catch (error) {
    expect(error).toMatchObject({
      code: 'automation.invalid_filter',
      messageRef: { params: { column } },
    });
  }
});

it('L18 §5.6: a filter of wildcards stays fast on a long value', () => {
  const filter = parseFilter(`/v:${'*a'.repeat(20)}b`);
  const before = process.hrtime.bigint();
  expect(matches(filter, { payload: { v: 'a'.repeat(50_000) } })).toBe(false);
  expect(Number(process.hrtime.bigint() - before) / 1e6).toBeLessThan(500);
});
