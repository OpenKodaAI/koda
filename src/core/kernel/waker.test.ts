import { describe, expect, it } from 'vitest';
import { FakeClock } from './clock';
import { Waker } from './waker';

describe('Waker (stream generators)', () => {
  it('remembers an event that fired while nobody waited, then wakes on the next one or the timer', async () => {
    const clock = new FakeClock(0);
    const waker = new Waker<'feed'>(clock);
    const signal = new AbortController().signal;
    waker.notify('feed');
    await expect(waker.wait(1_000, signal)).resolves.toBe('feed');
    const timed = waker.wait(1_000, signal);
    clock.advance(1_000);
    await expect(timed).resolves.toBe('timeout');
    const aborted = new AbortController();
    const pending = waker.wait(null, aborted.signal);
    aborted.abort();
    await expect(pending).resolves.toBe('abort');
  });
});
