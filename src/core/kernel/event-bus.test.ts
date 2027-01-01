import { describe, expect, it } from 'vitest';
import { createEventBus } from './event-bus';

interface Events extends Record<string, unknown> {
  tick: { n: number };
  other: string;
}

describe('event bus', () => {
  it('delivers typed payloads to subscribers until they unsubscribe', () => {
    const bus = createEventBus<Events>();
    const seen: number[] = [];
    const off = bus.on('tick', ({ n }) => seen.push(n));
    bus.emit('tick', { n: 1 });
    off();
    bus.emit('tick', { n: 2 });
    expect(seen).toEqual([1]);
  });

  it('isolates a throwing handler', () => {
    const errors: unknown[] = [];
    const bus = createEventBus<Events>((error) => errors.push(error));
    const seen: string[] = [];
    bus.on('other', () => {
      throw new Error('bad');
    });
    bus.on('other', (s) => seen.push(s));
    bus.emit('other', 'x');
    expect(seen).toEqual(['x']);
    expect(errors).toHaveLength(1);
  });

  it('awaits the next event and honours abort', async () => {
    const bus = createEventBus<Events>();
    const next = bus.next('tick');
    bus.emit('tick', { n: 9 });
    await expect(next).resolves.toEqual({ n: 9 });

    const controller = new AbortController();
    const pending = bus.next('tick', controller.signal);
    controller.abort(new Error('stop'));
    await expect(pending).rejects.toThrow('stop');
  });
});
