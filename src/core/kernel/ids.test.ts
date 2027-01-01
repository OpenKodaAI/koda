import { decodeTime } from 'ulid';
import { describe, expect, it } from 'vitest';
import { isId } from '@koda/contracts/ids';
import { FakeClock } from './clock';
import { createIdGenerator, createTestIdGenerator } from './ids';

describe('ids', () => {
  it('prefixes ULIDs whose time comes from the clock', () => {
    const clock = new FakeClock(Date.UTC(2026, 5, 1));
    const ids = createIdGenerator(clock);
    const id = ids.next('evt');
    expect(isId('evt', id)).toBe(true);
    expect(decodeTime(id.slice(4))).toBe(clock.now());
  });

  it('is monotonic within the same millisecond', () => {
    const ids = createIdGenerator(new FakeClock());
    const list = Array.from({ length: 50 }, () => ids.ulid());
    expect([...list].sort()).toEqual(list);
    expect(new Set(list).size).toBe(50);
  });

  it('is deterministic with a seed', () => {
    const a = createTestIdGenerator(new FakeClock(5), 7);
    const b = createTestIdGenerator(new FakeClock(5), 7);
    expect([a.next('agt'), a.next('agt')]).toEqual([b.next('agt'), b.next('agt')]);
    expect(createTestIdGenerator(new FakeClock(5), 8).next('agt')).not.toBe(
      createTestIdGenerator(new FakeClock(5), 7).next('agt'),
    );
  });
});
