import { afterEach, beforeEach, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { syncFixture, type SyncFixture, USER } from './testing';

/** The Core dies at the worst moments. A vendor write happens once, and nothing is lost. */

let t: MigratedTestDb;
let s: SyncFixture;
let account: `acc_${string}`;
let task: `tsk_${string}`;
beforeEach(async () => {
  t = migratedTestDb();
  s = syncFixture(t);
  account = s.account();
  s.tracker.add('i1');
  await s.link(account, { twoWay: true });
  task = await s.import(account, 'ENG-1');
  await s.after(1_000);
});
afterEach(async () => {
  await s.sync.stop();
  t.close();
});

const CHANGES = {
  title: () => s.tasks.update({ id: task, patch: { title: 'Mine' } }, USER),
  state: () => s.tasks.move({ id: task, stateId: 'in-review', beforeId: null }, USER),
  comment: () => s.tasks.comment({ id: task, text: 'Mine' }, USER),
} as const;
const there = () => {
  const { title, state, comments } = s.tracker.require('i1');
  return { title, state: state.id, comments: comments.map(({ text }) => text) };
};
const expected = {
  title: { title: 'Mine', state: 'st-todo', comments: [] },
  state: { title: 'Issue 1', state: 'st-review', comments: [] },
  comment: { title: 'Issue 1', state: 'st-todo', comments: ['Mine'] },
};
type Field = keyof typeof CHANGES;
const op = (field: Field) => (field === 'comment' ? 'comment' : 'change');

/** Holds the next request of this kind until the process that made it is gone. */
function hang(field: Field) {
  let release: () => void = () => undefined;
  const reached = new Promise<void>((seen) => {
    s.tracker.on = (kind) => {
      if (kind !== op(field)) return;
      s.tracker.on = undefined;
      seen();
      return new Promise<void>((done) => (release = done));
    };
  });
  return { reached, release: () => release() };
}

it.each(['title', 'state', 'comment'] as const)(
  'L17 AC 56, 50: a %s that was stored and not sent goes out once after a restart',
  async (field) => {
    s.flags.stopped = true;
    await CHANGES[field]();
    await s.quiet();
    s.flags.stopped = false;
    await s.crash();
    expect(there()).toEqual(expected[field]);
    expect(s.states(task)).toEqual([[field, 'sent']]);
    expect(s.tracker.count(op(field))).toBe(1);
  },
);

it.each(['title', 'state', 'comment'] as const)(
  'L17 AC 56, 50: a %s that arrived while the Core died is not sent again',
  async (field) => {
    const { reached, release } = hang(field);
    await CHANGES[field]();
    await reached;
    expect(s.states(task)).toEqual([[field, 'sending']]);
    // The request leaves. Its answer reaches nobody.
    await s.crash(release);
    expect(there()).toEqual(expected[field]);
    expect(s.states(task)).toEqual([[field, 'sent']]);
    expect(s.tracker.count(op(field))).toBe(1);
    expect(s.stored('task.sync_conflict')).toEqual([]);
  },
);

it('L17 AC 56: a row left on its way and overtaken by a newer change there loses to it', async () => {
  const { reached, release } = hang('state');
  await CHANGES.state();
  await reached;
  await s.crash(() => {
    release();
    s.tracker.on = async (kind) => {
      if (kind !== 'read') return;
      s.tracker.on = undefined;
      t.clock.advance(1_000);
      s.tracker.move('i1', 'st-done');
      await Promise.resolve();
    };
  });
  expect(there().state).toBe('st-done');
  expect(s.row(task)['state_id']).toBe('done');
  expect(s.tracker.count('change')).toBe(1);
});

it('L17 §5.10.4: an event that was noted and not read is read after a restart', async () => {
  s.tracker.edit('i1', { title: 'Theirs' });
  await s.sync.stop();
  await s.changed(account, 'i1');
  expect(s.row(task)['title']).toBe('Issue 1');
  await s.crash();
  expect(s.row(task)['title']).toBe('Theirs');
});
