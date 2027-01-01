import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeClock } from '../../kernel';
import type { OpenContext } from './open-context';
import { createSlots, type Slots } from './slots';

const MINUTE = 60_000;
const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

interface Fake extends OpenContext {
  crash(): void;
  closed: boolean;
  runs: string[];
}

let clock: FakeClock;
let slots: Slots;
let freed: number;
let made: Fake[];

function fake(profileId: string, closing: Promise<void> = Promise.resolve()): Fake {
  const lost = new Set<() => void>();
  const context: Fake = {
    id: `ctx-${made.length + 1}`,
    profileId,
    headless: true,
    closed: false,
    runs: [],
    pages: { runs: () => context.runs } as unknown as OpenContext['pages'],
    alive: () => !context.closed,
    onLost(listener) {
      lost.add(listener);
      return () => lost.delete(listener);
    },
    async close() {
      context.closed = true;
      await closing;
    },
    crash() {
      context.closed = true;
      for (const listener of lost) listener();
    },
  };
  made.push(context);
  return context;
}

const take = async (profile: string, run = `run-${profile}`, closing?: Promise<void>) => {
  const context = await slots.take(
    profile,
    () => Promise.resolve(fake(profile, closing)),
    (got) => (got as Fake).runs.push(run),
  );
  return context as Fake;
};

beforeEach(() => {
  clock = new FakeClock();
  freed = 0;
  made = [];
  slots = createSlots({ clock, idleMs: () => 10 * MINUTE, onFree: () => (freed += 1) });
});

describe('the places for browsers (L23 §5.1)', () => {
  it('gives two runs of one profile the same browser, also while it starts', async () => {
    const [a, b] = await Promise.all([take('p1', 'r1'), take('p1', 'r2')]);
    expect(a).toBe(b);
    expect(made).toHaveLength(1);
    expect(a.runs).toEqual(['r1', 'r2']);
    expect(slots.of('p1')).toBe(1);
  });

  it('rejects a fourth profile while three are in use, and lets it in after one closes', async () => {
    for (const profile of ['p1', 'p2', 'p3']) await take(profile);
    await expect(take('p4')).rejects.toMatchObject({ code: 'computer.busy' });
    expect(made).toHaveLength(3);
    await slots.close('ctx-2');
    expect(freed).toBe(1);
    await expect(take('p4')).resolves.toMatchObject({ profileId: 'p4' });
  });

  it('closes the browser that nobody uses for longest to make room (R4523)', async () => {
    const one = await take('p1');
    clock.advance(1_000);
    const two = await take('p2');
    await take('p3');
    one.runs = [];
    two.runs = [];
    await take('p4');
    expect([one.closed, two.closed]).toEqual([true, false]);
  });

  it('counts a browser that still closes', async () => {
    let done: () => void = () => undefined;
    const slow = new Promise<void>((resolve) => (done = resolve));
    await take('p1', 'r', slow);
    await take('p2');
    await take('p3');
    const closing = slots.close('ctx-1');
    const next = take('p4');
    await turn();
    expect(made).toHaveLength(3);
    done();
    await closing;
    await next;
    expect(made).toHaveLength(4);
  });

  it('closes after the idle time without an action, and an action starts the time again', async () => {
    const context = await take('p1');
    clock.advance(9 * MINUTE);
    const end = slots.begin(context.id);
    clock.advance(60 * MINUTE);
    await turn();
    expect(context.closed).toBe(false);
    end();
    end();
    clock.advance(10 * MINUTE - 1);
    await turn();
    expect(context.closed).toBe(false);
    clock.advance(1);
    await turn();
    expect(context.closed).toBe(true);
    expect(slots.of('p1')).toBe(0);
  });

  it('a session with the person keeps it open, and the time starts after that (L23 AC 26)', async () => {
    const context = await take('p1');
    slots.hold(context.id, 'cus-1', true);
    slots.hold(context.id, 'cus-2', true);
    clock.advance(30 * MINUTE);
    slots.hold(context.id, 'cus-1', false);
    clock.advance(30 * MINUTE);
    await turn();
    expect(context.closed).toBe(false);
    slots.hold(context.id, 'cus-2', false);
    clock.advance(9 * MINUTE);
    // A second release of the same session does not make it live longer.
    slots.hold(context.id, 'cus-2', false);
    clock.advance(MINUTE);
    await turn();
    expect(context.closed).toBe(true);
  });

  it('a browser that ended gives way to a new one', async () => {
    const context = await take('p1');
    context.crash();
    await turn();
    expect(slots.of('p1')).toBe(0);
    expect(await take('p1')).not.toBe(context);
  });

  it('a start that fails leaves its place free', async () => {
    const fail = () => Promise.reject(new Error('no'));
    await expect(slots.take('p1', fail, vi.fn())).rejects.toThrow('no');
    expect(slots.of('p1')).toBe(0);
    await take('p1');
  });

  it('a stop during a start closes the browser and gives it to nobody', async () => {
    const use = vi.fn();
    let ready: (context: OpenContext) => void = () => undefined;
    const starting = slots.take('p1', () => new Promise((resolve) => (ready = resolve)), use);
    starting.catch(() => undefined);
    const stopped = slots.closeAll();
    const context = fake('p1');
    ready(context);
    await stopped;
    await expect(starting).rejects.toMatchObject({ code: 'computer.ended' });
    expect(context.closed).toBe(true);
    expect(use).not.toHaveBeenCalled();
  });

  it('work on a folder and a start exclude each other, in both orders', async () => {
    await take('p1');
    await expect(slots.reserve('p1', () => Promise.resolve())).rejects.toMatchObject({
      code: 'browser.profile_in_use',
    });
    const order: string[] = [];
    let done: () => void = () => undefined;
    const work = slots.reserve('p2', async () => {
      await new Promise<void>((resolve) => (done = resolve));
      order.push('cleared');
    });
    const start = take('p2').then(() => order.push('started'));
    await turn();
    expect(made).toHaveLength(1);
    done();
    await Promise.all([work, start]);
    expect(order).toEqual(['cleared', 'started']);
  });

  it('a starting browser already counts as in use', async () => {
    const start = take('p1');
    await expect(slots.reserve('p1', () => Promise.resolve())).rejects.toMatchObject({
      code: 'browser.profile_in_use',
    });
    await start;
  });
});
