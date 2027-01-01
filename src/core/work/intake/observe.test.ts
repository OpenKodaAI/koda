import { expect, it } from 'vitest';
import { compareVersions, observe, type StoredItem } from './observe';
import type { VendorItem } from './ports';

const item = (patch: Partial<VendorItem>): VendorItem => ({
  kind: 'item',
  occurredAt: null,
  actor: null,
  resource: 'linear-team:t',
  item: { kind: 'issue', id: 'i1' },
  thread: 'i1',
  fields: {},
  raw: {},
  state: { status: 'todo', assignee: null },
  version: '200',
  ...patch,
});
const row: StoredItem = {
  fields: { status: 'todo', assignee: null, substatus: 'x' },
  version: '200',
  changeSeq: 3,
  updatedAt: 50,
};
const at = { now: 90, late: false };

it('L18 AC 57: an older version is dropped before the diff', () => {
  const older = item({ version: '199', state: { status: 'done' } });
  expect(observe(row, older, at)).toEqual({ kind: 'stale' });
});

it('L18 §5.7.3: a newer observation keeps what it does not name and counts once', () => {
  const next = observe(row, item({ version: '201', state: { status: 'done', assignee: 'a' } }), at);
  expect(next).toEqual({
    kind: 'take',
    changes: [
      { field: 'status', from: 'todo', to: 'done' },
      { field: 'assignee', from: null, to: 'a' },
    ],
    next: {
      fields: { status: 'done', assignee: 'a', substatus: 'x' },
      version: '201',
      changeSeq: 4,
      updatedAt: 90,
    },
    previousObservedAt: 50,
  });
});

it('L18 §5.7.3: the same values again change nothing but the time they were seen', () => {
  expect(observe(row, item({}), at)).toMatchObject({
    changes: [],
    next: { changeSeq: 3, updatedAt: 90 },
  });
});

it('L18 AC 57: without a version a different delivery is read again, a poll is not', () => {
  const loose = item({ version: null, state: { status: 'done' } });
  const stored = { ...row, version: null };
  expect(observe(stored, loose, { now: 90, late: true })).toEqual({ kind: 'reread' });
  expect(observe(stored, loose, at)).toMatchObject({ kind: 'take', changes: [{ to: 'done' }] });
  const same = item({ version: null });
  expect(observe(stored, same, { now: 90, late: true })).toMatchObject({ changes: [] });
});

it.each<[string, VendorItem['previous'], string[]]>([
  ['no record: nothing is claimed', undefined, []],
  ['a record of another field', { title: 'old' }, []],
  ['a record of the field', { status: 'backlog' }, ['status']],
])('L18 AC 64: first observation, %s', (_name, previous, fields) => {
  const seen = observe(undefined, item(previous ? { previous } : {}), at);
  expect(seen.kind === 'take' && seen.changes.map(({ field }) => field)).toEqual(fields);
  expect(seen).toMatchObject({ previousObservedAt: null, next: { version: '200' } });
});

it('L18 §5.7.1: versions compare by time, then by a numbered change', () => {
  expect(compareVersions('9', '10')).toBeLessThan(0);
  expect(compareVersions('10:7', '10:12')).toBeLessThan(0);
  expect(compareVersions('10:beef', '10:cafe')).toBe(0);
});
