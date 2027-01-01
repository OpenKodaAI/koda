import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { attempt } from './sqlite';
import { migratedTestDb } from './testing';

let t: ReturnType<typeof migratedTestDb>;
beforeEach(() => {
  t = migratedTestDb();
});
afterEach(() => t.close());

const upsert = (topic: string, entityId: string | null = null) => ({
  topic,
  entityId,
  op: 'upsert' as const,
});

describe('change feed', () => {
  it('assigns gap-free sequence numbers in commit order', () => {
    t.db.write((tx) => t.feed.append(tx, [upsert('agents', 'agt_1'), upsert('settings')]));
    t.db.write((tx) => t.feed.append(tx, [upsert('agents', 'agt_2')]));
    expect(t.feed.head()).toBe(3);
    expect(t.feed.read(0)).toEqual({
      type: 'items',
      cursor: 3,
      items: [
        { seq: 1, topic: 'agents', entityId: 'agt_1', op: 'upsert' },
        { seq: 2, topic: 'settings', entityId: null, op: 'upsert' },
        { seq: 3, topic: 'agents', entityId: 'agt_2', op: 'upsert' },
      ],
    });
  });

  it('resumes after a cursor and returns nothing new at the head', () => {
    for (let i = 0; i < 5; i++)
      t.db.write((tx) => t.feed.append(tx, [upsert('tasks', `tsk_${i}`)]));
    const page = t.feed.read(3);
    expect(page).toMatchObject({ type: 'items', cursor: 5 });
    expect(page.type === 'items' && page.items.map((i) => i.seq)).toEqual([4, 5]);
    expect(t.feed.read(5)).toEqual({ type: 'items', items: [], cursor: 5 });
    expect(t.feed.read(0, 2)).toMatchObject({ cursor: 2 });
  });

  it('writes nothing when the transaction rolls back (L01 §10.14)', () => {
    expect(() =>
      t.db.write((tx) => {
        t.feed.append(tx, [upsert('agents', 'agt_1')]);
        throw new Error('forced');
      }),
    ).toThrow('forced');
    expect(t.feed.head()).toBe(0);
    t.db.write((tx) => t.feed.append(tx, [upsert('agents', 'agt_1')]));
    expect(t.feed.head()).toBe(1);
  });

  it('notifies after commit only', () => {
    const heads: number[] = [];
    t.bus.on('feed.appended', ({ head }) => heads.push(head));
    t.db.write((tx) => {
      t.feed.append(tx, [upsert('agents')]);
      expect(heads).toEqual([]);
    });
    expect(heads).toEqual([1]);
  });

  it('tells once for a transaction, however many parts of it wrote rows (R5681)', () => {
    const heads: number[] = [];
    t.bus.on('feed.appended', ({ head }) => heads.push(head));
    t.db.write((tx) => {
      t.feed.append(tx, [upsert('agents')]);
      t.feed.append(tx, [upsert('tasks'), upsert('inbox')]);
      expect(() =>
        attempt(tx, () => {
          t.feed.append(tx, [upsert('settings')]);
          throw new Error('forced');
        }),
      ).toThrow('forced');
    });
    expect(heads).toEqual([3]);
    // The part that failed was the last one to ask, and the others are told all the same.
    expect(t.feed.head()).toBe(3);
  });

  it('answers resync when the position was pruned (L01 §10.15)', () => {
    for (let i = 0; i < 10; i++) {
      t.db.write((tx) => t.feed.append(tx, [upsert('agents', `agt_${i}`)]));
      t.clock.advance(60_000);
    }
    t.clock.advance(24 * 60 * 60 * 1000);
    expect(t.feed.prune({ keepNewest: 4 })).toBe(6);
    expect(t.feed.read(2)).toEqual({ type: 'resync', head: 10 });
    expect(t.feed.read(6)).toMatchObject({ type: 'items', cursor: 10 });
    expect(t.feed.prune({ keepNewest: 0 })).toBe(4);
    expect(t.feed.read(9)).toEqual({ type: 'resync', head: 10 });
    expect(t.feed.read(10)).toEqual({ type: 'items', items: [], cursor: 10 });
  });

  it('keeps rows younger than the retention window', () => {
    t.db.write((tx) => t.feed.append(tx, [upsert('agents')]));
    expect(t.feed.prune({ keepNewest: 0 })).toBe(0);
  });

  it('answers resync for a cursor ahead of the head (database restored from a backup)', () => {
    expect(t.feed.read(7)).toEqual({ type: 'resync', head: 0 });
  });

  it('refuses appends outside a transaction and bad topics', () => {
    expect(() =>
      t.feed.append({ conn: t.db.conn, afterCommit: () => {} }, [upsert('agents')]),
    ).toThrow(expect.objectContaining({ code: 'core.internal' }));
    expect(() => t.db.write((tx) => t.feed.append(tx, [upsert('agent:agt_1')]))).toThrow(/topic/);
    // A name of `PLAIN_COLLECTIONS` can have a capital letter.
    expect(() => t.db.write((tx) => t.feed.append(tx, [upsert('taskSources')]))).not.toThrow();
  });
});
