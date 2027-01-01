import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import { createRoom, type RoomRule } from './crowd';
import { LIMITS, createLimits } from './limits';
import { sourceOf } from './source';

let t: MigratedTestDb;
beforeEach(() => {
  t = migratedTestDb();
});
afterEach(() => t.close());
const MINUTE = 60_000;

describe('L24 §5.7: limits', () => {
  it('blocks a source at its tenth bad handshake for 15 minutes, also after a restart', () => {
    const limits = createLimits(t);
    for (let i = 0; i < 9; i += 1) limits.handshakeFailed('10.0.0.1');
    expect(limits.blocked('10.0.0.1')).toBe(false);
    limits.handshakeFailed('10.0.0.1');
    expect(limits.blocked('10.0.0.1')).toBe(true);
    expect(limits.blocked('10.0.0.2')).toBe(false);
    expect(createLimits(t).blocked('10.0.0.1')).toBe(true);
    t.clock.advance(15 * MINUTE);
    expect(limits.blocked('10.0.0.1')).toBe(false);
  });

  it('forgets a failure after ten minutes and never blocks nobody', () => {
    const limits = createLimits(t);
    for (let i = 0; i < 9; i += 1) limits.handshakeFailed('10.0.0.1');
    t.clock.advance(10 * MINUTE);
    limits.handshakeFailed('10.0.0.1');
    expect(limits.blocked('10.0.0.1')).toBe(false);
    const told = Array.from({ length: 30 }, () => limits.handshakeFailed(null));
    expect(limits.blocked(null)).toBe(false);
    expect(told.filter(Boolean)).toHaveLength(9);
  });

  it('keeps a bounded list of sources and of blocks', () => {
    const limits = createLimits(t);
    for (let i = 0; i < LIMITS.sources + 50; i += 1) limits.handshakeFailed(`s${i.toString()}`);
    expect(limits.remembered).toBe(LIMITS.sources);
    t.db.write(({ conn }) => {
      const insert = conn.prepare(
        "insert into remote_blocks values ('src:' || ?, ?, 'handshake_failures')",
      );
      for (let i = 0; i < 1_100; i += 1) insert.run(`b${i.toString()}`, t.clock.now() + 1_000 + i);
    });
    for (let i = 0; i < 10; i += 1) limits.handshakeFailed('10.0.0.1');
    const count = t.db.conn.prepare('select count(*) from remote_blocks').pluck().get();
    expect(count).toBe(LIMITS.sources);
    expect(limits.blocked('10.0.0.1')).toBe(true);
  });

  it('lets one source claim five times in a minute', () => {
    const limits = createLimits(t);
    const tries = Array.from({ length: 7 }, () => limits.mayClaim('10.0.0.1'));
    expect(tries).toEqual([true, true, true, true, true, false, false]);
    expect(limits.mayClaim('10.0.0.2')).toBe(true);
    expect(Array.from({ length: 9 }, () => limits.mayClaim(null)).every(Boolean)).toBe(true);
    t.clock.advance(MINUTE);
    expect(limits.mayClaim('10.0.0.1')).toBe(true);
  });
});

describe('R4785: a room of strangers', () => {
  const room = (rule: Partial<RoomRule> = {}) =>
    createRoom(t.clock, { limit: 4, share: 2, keepMs: 1_000, ...rule });

  it('takes the place of the oldest of its own source, or of the busiest one', () => {
    const strangers = room({ keepMs: 0 });
    const drops = Array.from({ length: 5 }, () => vi.fn());
    const [b1, a1, a2, c1] = drops;
    const leave = strangers.enter('b', b1 ?? vi.fn());
    strangers.enter('a', a1 ?? vi.fn());
    strangers.enter('a', a2 ?? vi.fn());
    // The source has its share, although the room is not full.
    strangers.enter('a', () => undefined);
    expect(a1).toHaveBeenCalledOnce();
    strangers.enter('c', c1 ?? vi.fn());
    expect(strangers.size).toBe(4);
    strangers.enter('d', () => undefined);
    expect(a2).toHaveBeenCalledOnce();
    expect(b1).not.toHaveBeenCalled();
    expect(c1).not.toHaveBeenCalled();
    leave?.();
    expect(strangers.size).toBe(3);
  });

  it('gives each one its second, and refuses the newest until then', () => {
    const strangers = room();
    const first = vi.fn();
    strangers.enter(null, first);
    for (let i = 0; i < 3; i += 1) expect(strangers.enter(null, vi.fn())).toBeDefined();
    expect(strangers.enter(null, vi.fn())).toBeUndefined();
    t.clock.advance(999);
    expect(strangers.enter(null, vi.fn())).toBeUndefined();
    expect(first).not.toHaveBeenCalled();
    t.clock.advance(1);
    expect(strangers.enter(null, vi.fn())).toBeDefined();
    expect(first).toHaveBeenCalledOnce();
    expect(strangers.size).toBe(4);
  });
});

describe('R4786: a blocked source', () => {
  it('may still greet, at a rate, and its failures do not count again', () => {
    const limits = createLimits(t);
    expect(Array.from({ length: 200 }, () => limits.mayGreet('10.0.0.1')).every(Boolean)).toBe(
      true,
    );
    for (let i = 0; i < 10; i += 1) expect(limits.handshakeFailed('10.0.0.1')).toBe(true);
    expect(limits.handshakeFailed('10.0.0.1')).toBe(false);
    const { burst, perSecond } = LIMITS.whileBlocked;
    const greets = () => Array.from({ length: 200 }, () => limits.mayGreet('10.0.0.1'));
    expect(greets().filter(Boolean)).toHaveLength(burst);
    t.clock.advance(1_000);
    expect(greets().filter(Boolean)).toHaveLength(perSecond);
    expect(limits.mayGreet('10.0.0.2')).toBe(true);
    expect(limits.mayGreet(null)).toBe(true);
  });

  it('R4787: a hundred addresses of one link have one budget', () => {
    const limits = createLimits(t);
    const none = { configured: false, value: undefined };
    const all = Array.from({ length: 100 }, (_, i) => sourceOf(`fe80::${(i + 1).toString(16)}%en0`, none)); // prettier-ignore
    for (const source of all.slice(0, 10)) limits.handshakeFailed(source);
    expect(all.every((source) => limits.blocked(source))).toBe(true);
    expect(all.filter((source) => limits.mayClaim(source))).toHaveLength(LIMITS.claimsPerMinute);
  });
});
