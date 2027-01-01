import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { KodaError } from '../kernel';
import {
  createWorkEvents,
  MAX_EVENT_ATTEMPTS,
  RETRY_MS,
  type EventConsumer,
} from './event-consumers';
import { createEventCursors } from './event-cursors';
import { createEventStore } from './events';
import type { JsonValue } from './ports';
import { migratedTestDb, type MigratedTestDb } from './testing';

const AGENT = 'agt_01J00000000000000000000001';
const names = ['agent.created', 'agent.archived'] as const;
type Name = (typeof names)[number];

let t: MigratedTestDb;
let listeners: Set<() => void>;
const warn = vi.fn();
beforeEach(() => {
  t = migratedTestDb();
  listeners = new Set();
  warn.mockReset();
});
afterEach(() => t.close());

const cursors = () => createEventCursors(t);
const hub = (db = t.db) =>
  createWorkEvents({
    ...{ ...t, db },
    cursors: cursors(),
    warn,
    onFeedAppended(handler) {
      listeners.add(handler);
      return () => listeners.delete(handler);
    },
  });

function store(name: string, payload: Record<string, JsonValue> = { agentId: AGENT }, wake = true) {
  const { seq } = t.db.write((tx) =>
    createEventStore(t).append(tx, { name, principal: 'local-desktop', payload }),
  );
  if (wake) for (const listener of listeners) listener();
  return seq;
}

/** Handled events land in a table, so a rollback takes them back. */
function recorder(name: string, extra: Partial<EventConsumer<Name>> = {}): EventConsumer<Name> {
  return {
    name,
    events: names,
    handle(event, tx) {
      tx.conn
        .prepare('insert into kernel_meta (key, value, updated_at) values (?, ?, 0)')
        .run(`${name}:${event.seq.toString()}`, JSON.stringify(event.name));
    },
    ...extra,
  };
}

const handled = (name: string) =>
  t.db.conn
    .prepare('select key from kernel_meta where key like ? order by rowid')
    .pluck()
    .all(`${name}:%`)
    .map((key) => Number(String(key).slice(name.length + 1)));

it('L18 §2.5: a consumer without a cursor starts at the head and then handles each event once', () => {
  store('agent.created');
  const events = hub();
  events.consume(recorder('triggers'));
  events.start();
  expect(handled('triggers')).toEqual([]);
  const first = store('agent.created');
  store('agent.updated');
  const second = store('agent.archived');
  events.drain();
  expect(handled('triggers')).toEqual([first, second]);
  events.stop();

  const missed = store('agent.created');
  const again = hub();
  again.consume(recorder('triggers'));
  again.start();
  expect(handled('triggers')).toEqual([first, second, missed]);
  const head = store('agent.updated');
  hub().start();
  expect(cursors().get('triggers')).toBe(missed);
  const restarted = hub();
  restarted.consume(recorder('triggers'));
  restarted.start();
  expect(cursors().get('triggers')).toBe(head);
});

it('R4104: a projection is rebuilt when its cursor is missing', () => {
  store('agent.created');
  const rebuild = vi.fn();
  const events = hub();
  events.start();
  events.consume(recorder('task-dev', { rebuild }));
  expect(rebuild).toHaveBeenCalledTimes(1);
  store('agent.created');
  expect(handled('task-dev')).toHaveLength(1);
  expect(rebuild).toHaveBeenCalledTimes(1);
});

it('R4104: a failed event leaves nothing behind, is tried three times and then passed over', () => {
  const events = hub();
  let failing = true;
  const attempts: number[] = [];
  const published = vi.fn();
  const base = recorder('triggers');
  events.consume({
    ...base,
    handle(event, tx) {
      base.handle(event, tx);
      tx.afterCommit(published);
      attempts.push(event.seq);
      if (failing) throw new Error('locked');
    },
  });
  events.consume(recorder('task-rules'));
  events.start();
  const first = store('agent.created');
  // The other consumer is not held back, and the failed one shows no effect.
  expect(handled('task-rules')).toEqual([first]);
  expect(handled('triggers')).toEqual([]);
  expect(published).not.toHaveBeenCalled();
  failing = false;
  t.clock.advance(RETRY_MS);
  expect(handled('triggers')).toEqual([first]);
  expect(published).toHaveBeenCalledTimes(1);

  failing = true;
  attempts.length = 0;
  const poison = store('agent.created');
  for (let i = 0; i < MAX_EVENT_ATTEMPTS + 2; i += 1) t.clock.advance(RETRY_MS);
  expect(attempts).toEqual([poison, poison, poison]);
  expect(t.clock.pendingTimers()).toBe(0);
  failing = false;
  const next = store('agent.created');
  expect(handled('triggers')).toEqual([first, next]);
});

it('R4579: what other consumers do does not use up the attempts of a failed event', () => {
  const events = hub();
  const attempts: number[] = [];
  let failing = true;
  const base = recorder('triggers');
  events.consume({
    ...base,
    handle(event, tx) {
      attempts.push(event.seq);
      if (failing) throw new Error('locked');
      base.handle(event, tx);
    },
  });
  events.consume(recorder('task-rules'));
  events.start();
  const first = store('agent.created');
  const second = store('agent.archived');
  store('agent.created');
  events.drain();
  expect(handled('task-rules')).toHaveLength(3);
  expect(attempts).toEqual([first]);
  t.clock.advance(RETRY_MS);
  expect(attempts).toEqual([first, first]);
  failing = false;
  t.clock.advance(RETRY_MS);
  expect(handled('triggers').slice(0, 2)).toEqual([first, second]);
  expect(handled('triggers')).toHaveLength(3);
  expect(t.clock.pendingTimers()).toBe(0);
});

it('R4104: a passed over event rebuilds a projection, and a failed rebuild does not stop the consumer', () => {
  const events = hub();
  const rebuild = vi.fn();
  events.consume({
    ...recorder('needs-you'),
    rebuild,
    handle() {
      throw new Error('bad');
    },
  });
  events.start();
  rebuild.mockClear();
  store('agent.created');
  for (let i = 0; i < MAX_EVENT_ATTEMPTS; i += 1) t.clock.advance(RETRY_MS);
  expect(rebuild).toHaveBeenCalledTimes(1);
  rebuild.mockImplementation(() => {
    throw new Error('worse');
  });
  const last = store('agent.created');
  for (let i = 0; i < MAX_EVENT_ATTEMPTS; i += 1) t.clock.advance(RETRY_MS);
  expect(cursors().get('needs-you')).toBe(last);
});

it('L18 §2.5: a projection whose first rebuild failed has no position and is built at the next start', () => {
  store('agent.created');
  let failing = true;
  const built = vi.fn();
  const consumer = recorder('needs-you', {
    rebuild() {
      if (failing) throw new Error('locked');
      built();
    },
  });
  const first = hub();
  first.consume(consumer);
  first.start();
  first.stop();
  expect(cursors().get('needs-you')).toBeUndefined();
  failing = false;
  const second = hub();
  second.consume(consumer);
  second.start();
  expect(built).toHaveBeenCalledTimes(1);
  expect(cursors().get('needs-you')).toBe(1);
});

it('L18 §2.5: a rebuild that failed after a passed over event is tried again with the next event', () => {
  const events = hub();
  const rebuild = vi.fn();
  let failing = true;
  const base = recorder('needs-you');
  events.consume({
    ...base,
    rebuild,
    handle(event, tx) {
      if (failing) throw new Error('bad');
      base.handle(event, tx);
    },
  });
  events.start();
  rebuild.mockImplementation(() => {
    throw new Error('worse');
  });
  store('agent.created');
  for (let i = 0; i < MAX_EVENT_ATTEMPTS; i += 1) t.clock.advance(RETRY_MS);
  failing = false;
  rebuild.mockReset();
  const last = store('agent.created');
  expect(rebuild).toHaveBeenCalledTimes(1);
  expect(cursors().get('needs-you')).toBe(last);
});

it('L18 §2.5: events that a handler stores are handled in the same drain', () => {
  const events = hub();
  const base = recorder('triggers');
  events.consume({
    ...base,
    handle(event, tx) {
      base.handle(event, tx);
      if (event.name === 'agent.created')
        createEventStore(t).append(tx, {
          name: 'agent.archived',
          principal: 'system',
          payload: { agentId: AGENT },
        });
    },
  });
  events.start();
  const first = store('agent.created');
  expect(handled('triggers')).toEqual([first, first + 1]);
});

it('L18 §2.4: a row that does not decode or names another actor is skipped', () => {
  const events = hub();
  events.consume(recorder('triggers'));
  events.start();
  store('agent.created', { agentId: 'nope' });
  const good = store('agent.created');
  expect(handled('triggers')).toEqual([good]);
});

it('L18 §2.4: an event whose actor is described, not a principal, reaches its consumer', () => {
  const events = hub();
  const actors: unknown[] = [];
  events.consume({
    name: 'tasks',
    events: ['task.created'],
    handle: (event) => void actors.push([event.principal, event.payload.actor]),
  });
  events.start();
  const taskId = 'tsk_01J00000000000000000000001';
  store('task.created', { taskId, actor: { kind: 'user' } });
  store('task.created', { taskId, actor: { kind: 'agent', agentId: AGENT } });
  expect(actors).toEqual([
    ['local-desktop', { kind: 'user' }],
    ['local-desktop', { kind: 'agent', agentId: AGENT }],
  ]);
});

it('R5682: many events share a transaction, and the one that fails takes nothing of the others', () => {
  const events = hub();
  const base = recorder('triggers');
  const told: number[] = [];
  let failing = 0;
  events.consume({
    ...base,
    handle(event, tx) {
      base.handle(event, tx);
      tx.afterCommit(() => told.push(event.seq));
      if (event.seq === failing) throw new Error('locked');
    },
  });
  events.start();
  const seqs = Array.from({ length: 6 }, () => store('agent.created', undefined, false));
  failing = seqs[3] as number;
  const write = vi.spyOn(t.db, 'write');
  events.drain();
  expect(write).toHaveBeenCalledTimes(1);
  expect(handled('triggers')).toEqual(seqs.slice(0, 3));
  expect(told).toEqual(seqs.slice(0, 3));
  expect(cursors().get('triggers')).toBe(seqs[2]);
  failing = 0;
  t.clock.advance(RETRY_MS);
  expect(handled('triggers')).toEqual(seqs);
  expect(told).toEqual(seqs);
});

it('R5682: a transaction of events ends with its slice of time, and with a cut nothing is lost', () => {
  const base = recorder('triggers');
  const slow = {
    ...base,
    handle: (event: Parameters<typeof base.handle>[0], tx: Parameters<typeof base.handle>[1]) => {
      base.handle(event, tx);
      t.clock.advance(1);
    },
  };
  const events = hub();
  events.consume(slow);
  events.start();
  const seqs = Array.from({ length: 7 }, () => store('agent.created', undefined, false));
  const write = t.db.write.bind(t.db);
  let left = 2;
  // The Core ends when two slices are written.
  const spy = vi.spyOn(t.db, 'write').mockImplementation((fn) => {
    if (left-- === 0) throw new Error('gone');
    return write(fn);
  });
  events.drain();
  expect(handled('triggers')).toEqual(seqs.slice(0, 6));
  events.stop();
  spy.mockRestore();
  const again = hub();
  again.consume(base);
  again.start();
  expect(handled('triggers')).toEqual(seqs);
});

/** Every write fails as `sqlite.ts` reports a full disk, or a file that another program holds. */
function failingDb() {
  const state = { code: undefined as 'storage.disk_full' | 'db.busy' | undefined };
  const write = ((...args: Parameters<typeof t.db.write>) => {
    if (state.code) throw new KodaError(state.code);
    return t.db.write(...args);
  }) as typeof t.db.write;
  return { state, db: { ...t.db, write } };
}

it.each(['storage.disk_full', 'db.busy'] as const)(
  'R5766: with %s an event stays where it is, for as long as it takes, and is handled after it',
  (code) => {
    const { state, db } = failingDb();
    const events = hub(db);
    events.consume(recorder('triggers'));
    const rebuild = vi.fn();
    events.consume(recorder('task-dev', { rebuild }));
    events.start();
    rebuild.mockClear();
    const before = cursors().get('triggers');
    const first = store('agent.created', undefined, false);
    const second = store('agent.archived', undefined, false);
    state.code = code;
    for (const listener of listeners) listener();
    // The clock of the tests lets a throw of a timer through.
    t.clock.advance(3_600_000);
    expect(cursors().get('triggers')).toBe(before);
    expect(warn.mock.calls.length).toBeLessThan(300);
    // A new start while the disk is full moves nothing either.
    events.stop();
    events.start();
    expect(cursors().get('triggers')).toBe(before);
    state.code = undefined;
    t.clock.advance(60_000);
    expect([handled('triggers'), handled('task-dev')]).toEqual([
      [first, second],
      [first, second],
    ]);
    expect(rebuild).not.toHaveBeenCalled();
    expect(t.clock.pendingTimers()).toBe(0);
  },
);

it('R5766: an event that cannot be passed over stays, and is passed over when the disk has room', () => {
  const { state, db } = failingDb();
  const events = hub(db);
  let bad = true;
  const base = recorder('triggers');
  let tries = 0;
  events.consume({
    ...base,
    handle(event, tx) {
      tries += 1;
      // The disk fills between the last attempt and the write that passes over it.
      if (bad && tries === MAX_EVENT_ATTEMPTS) state.code = 'storage.disk_full';
      if (bad) throw new Error('bad');
      base.handle(event, tx);
    },
  });
  events.start();
  const poison = store('agent.created');
  for (let i = 1; i < MAX_EVENT_ATTEMPTS; i += 1) t.clock.advance(RETRY_MS);
  expect([tries, cursors().get('triggers')]).toEqual([MAX_EVENT_ATTEMPTS, poison - 1]);
  state.code = undefined;
  t.clock.advance(60_000);
  expect(cursors().get('triggers')).toBe(poison);
  bad = false;
  const next = store('agent.created');
  expect(handled('triggers')).toEqual([next]);
});

it('R5766: a disk that is full at the start of the Core does not end it', () => {
  const first = hub();
  first.consume(recorder('triggers'));
  first.start();
  first.stop();
  store('agent.updated', undefined, false);
  const { state, db } = failingDb();
  state.code = 'storage.disk_full';
  const events = hub(db);
  events.consume(recorder('triggers'));
  expect(() => events.start()).not.toThrow();
});

it('R5766: a statement that finds the disk full is not the fault of the event', () => {
  const events = hub();
  let full = true;
  const base = recorder('triggers');
  events.consume({
    ...base,
    handle(event, tx) {
      if (full) throw Object.assign(new Error('database or disk is full'), { code: 'SQLITE_FULL' });
      base.handle(event, tx);
    },
  });
  events.start();
  const event = store('agent.created');
  t.clock.advance(600_000);
  full = false;
  t.clock.advance(60_000);
  expect(handled('triggers')).toEqual([event]);
});
