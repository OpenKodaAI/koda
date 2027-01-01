import { describe, expect, it, vi } from 'vitest';
import { FakeMainClock } from './fake-core.test-support';
import { prepareRemoval, removalFlags, type PrepareRemoval } from './prepare-removal';

function setup(over: Partial<Parameters<typeof prepareRemoval>[0]> = {}) {
  const clock = new FakeMainClock();
  const lines: string[] = [];
  const order: string[] = [];
  const call = vi.fn<PrepareRemoval>(async () => {
    order.push('call');
    return { steps: [{ key: 'removal.wake', ok: true }] };
  });
  const run = prepareRemoval({
    clock,
    wipeData: true,
    lock: () => true,
    connect: async () => {
      order.push('core');
      return call;
    },
    stop: async () => void order.push('stop'),
    finish: () => (order.push('finish'), true),
    print: (line) => void lines.push(line),
    ...over,
  });
  return { clock, lines, order, call, run };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

describe('--prepare-removal', () => {
  it('is read from the command line only as a whole word', () => {
    expect(removalFlags(['Koda.exe'])).toBeUndefined();
    expect(removalFlags(['Koda.exe', '--prepare-removal=no'])).toBeUndefined();
    expect(removalFlags(['Koda.exe', '--wipe-data'])).toBeUndefined();
    expect(removalFlags(['Koda.exe', '--prepare-removal'])).toEqual({ wipeData: false });
    expect(removalFlags(['Koda.exe', '--prepare-removal', '--wipe-data'])).toEqual({
      wipeData: true,
    });
  });

  it('L01 AC 35: starts the Core, runs the clean-up, prints each step and exits 0', async () => {
    const t = setup();
    expect(await t.run).toBe(0);
    expect(t.order).toEqual(['core', 'call', 'stop']);
    expect(t.call).toHaveBeenCalledWith({ wipeData: true, forgetHosts: false });
    expect(t.lines).toEqual(['removal.wake: ok']);
  });

  it('L01 AC 35: a step that failed, an error and an odd answer exit 1', async () => {
    const answers: PrepareRemoval[] = [
      async () => ({
        steps: [
          { key: 'a', ok: true },
          { key: 'b', ok: false },
        ],
      }),
      async () => ({ steps: 'all' }),
      () => Promise.reject(new Error('/home/canary')),
    ];
    for (const answer of answers) {
      const t = setup({ connect: async () => answer });
      expect(await t.run).toBe(1);
      expect(t.order).toEqual(['stop']);
      expect(t.lines.join()).not.toContain('canary');
    }
  });

  it('L01 AC 35: gives up in time for the Core to stop within 60 s', async () => {
    const t = setup({ connect: () => new Promise(() => undefined) });
    await settle();
    expect(t.order).toEqual([]);
    t.clock.advance(55_000);
    expect(await t.run).toBe(1);
    expect(t.lines).toEqual(['prepare-removal: timed out']);
    expect(t.order).toEqual(['stop']);
  });

  it('L01 AC 35: starts nothing beside a running Koda', async () => {
    const t = setup({ lock: () => false });
    expect(await t.run).toBe(1);
    expect(t.order).toEqual([]);
    expect(t.lines).toEqual(['prepare-removal: Koda is running; quit it first']);
  });

  it('L29 AC 20: empties the data folder only after a wipe that is whole and a Core that has ended', async () => {
    const answer = (ok: boolean) => async () => ({
      steps: [
        { key: 'secrets', ok },
        { key: 'data', ok },
      ],
    });
    const whole = setup({ connect: async () => answer(true) });
    expect(await whole.run).toBe(0);
    expect(whole.order).toEqual(['stop', 'finish']);

    const kept = setup({ connect: async () => answer(false) });
    expect(await kept.run).toBe(1);
    expect(kept.order).toEqual(['stop']);

    const left = setup({ connect: async () => answer(true), finish: () => false });
    expect(await left.run).toBe(1);
    expect(left.lines.at(-1)).toBe('prepare-removal: the data folder could not be emptied');
  });
});
