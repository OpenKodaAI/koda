import { describe, expect, it, vi } from 'vitest';
import { migratedTestDb, seedToolRun } from '../../db/testing';
import type { ComputerAction } from '../ports';
import { createLiveView, type LiveEvent } from './live-view';
import { sessionBench } from './testing';

const look: ComputerAction<void> = {
  class: 'observe',
  name: 'browser_snapshot',
  params: {},
  run: async () => undefined,
};

function watching(b: ReturnType<typeof sessionBench>) {
  const { clock, frames } = b.deps;
  const previewOf = vi.spyOn(frames, 'previewOf');
  const live = createLiveView({ clock, machine: b.sessions.machine, frames });
  return {
    live,
    previewOf,
    watch(id: string) {
      const stop = new AbortController();
      const events: LiveEvent[] = [];
      const done = (async () => {
        for await (const event of live.open(id, stop.signal)) events.push(event);
      })();
      return {
        events,
        done,
        stop: () => stop.abort(),
        items: () => events.filter(({ type }) => type === 'items'),
      };
    },
  };
}
const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

describe('the live view', () => {
  it('L23 §3.1: at most two pictures a second, and one drawing for all who watch', async () => {
    const b = sessionBench(migratedTestDb(), seedToolRun);
    const { live, previewOf, watch } = watching(b);
    const { id } = await b.open('browser');
    const [one, two] = [watch(id), watch(id)];
    let n = 0;
    previewOf.mockImplementation(async () => ({
      jpeg: new Uint8Array([(n += 1)]),
      at: new Date(n).toISOString(),
      widthPx: 640,
      heightPx: 400,
    }));
    await turn();
    previewOf.mockClear();
    for (let ms = 0; ms < 3_000; ms += 50) {
      b.clock.advance(50);
      await turn();
    }
    expect(previewOf).toHaveBeenCalledTimes(6);
    expect(one.items().length).toBeLessThanOrEqual(7);
    expect(one.items().length).toBeGreaterThanOrEqual(6);
    expect(two.items().length).toBe(one.items().length);
    one.stop();
    await one.done;
    expect(live.viewed()).toBe(1);
    two.stop();
    await two.done;
    expect(live.viewed()).toBe(0);
    previewOf.mockClear();
    b.clock.advance(5_000);
    await turn();
    expect(previewOf).not.toHaveBeenCalled();
  });

  it('L23 AC 37: shows nothing new while a person has the page, and ends with the session', async () => {
    const b = sessionBench(migratedTestDb(), seedToolRun);
    const { watch } = watching(b);
    const { id } = await b.open('browser');
    const viewer = watch(id);
    await b.settle(b.sessions.act(id, look));
    b.clock.advance(500);
    await turn();
    expect(viewer.items()).toHaveLength(1);
    const taken = b.sessions.takeOver(id, {
      reasonKey: 'computer.takeover.captcha',
      signal: new AbortController().signal,
    });
    taken.catch(() => undefined);
    await turn();
    for (let n = 0; n < 6; n += 1) {
      b.clock.advance(500);
      await turn();
    }
    expect(viewer.items()).toHaveLength(1);
    await b.settle(b.sessions.end(id, 'stopped_by_user'));
    await viewer.done;
    expect(viewer.events.at(-1)).toEqual({ type: 'end', reason: 'completed' });
  });

  it('refuses a session that is over or unknown', async () => {
    const b = sessionBench(migratedTestDb(), seedToolRun);
    const { live } = watching(b);
    const { id } = await b.open('browser');
    await b.settle(b.sessions.end(id, 'completed'));
    const { signal } = new AbortController();
    expect(() => live.open(id, signal)).toThrow(
      expect.objectContaining({ code: 'computer.ended' }),
    );
    expect(() => live.open('cus_x', signal)).toThrow(
      expect.objectContaining({ code: 'computer.not_found' }),
    );
  });
});
