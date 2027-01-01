import { describe, expect, it, vi } from 'vitest';
import { FakeClock, KodaError } from '../../kernel';
import { createIdle, type Turn } from './idle';

/** When an update may begin (L24b §5.22): never in the middle of somebody's work. */

const HOST = 'hst_a';
type Answer = string[] | KodaError;

function rig(first: Answer) {
  const clock = new FakeClock(1_000_000);
  const listeners = new Set<(hostId: string) => void>();
  const now = { runs: first, state: 'linked', linked: true, stops: 0, onStop: () => {} };
  const call = {
    system: {
      v1: {
        listRuns: () =>
          now.runs instanceof KodaError
            ? Promise.reject(now.runs)
            : Promise.resolve({ items: now.runs }),
        stopRuns: () => {
          now.stops += 1;
          now.onStop();
          return Promise.resolve({});
        },
      },
    },
  };
  const idle = createIdle({
    clock,
    cores: {
      current: () => (now.linked ? { call } : undefined),
      frozen: () => undefined,
      status: () => ({ state: now.state }),
      onStatus: (listener: (hostId: string) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    } as never,
  });
  const over = new AbortController();
  const step = vi.fn();
  const waits = vi.fn();
  const turn: Turn = { stopRuns: false, repair: false };
  let ended: unknown;
  const begin = () =>
    void idle.free(HOST, turn, { step, waits }, over.signal).then(
      () => (ended = 'free'),
      (error: unknown) => (ended = error),
    );
  return {
    ...{ clock, now, idle, over, step, waits, turn, begin },
    ended: () => expect.poll(() => ended, { interval: 1 }),
    changed: () => listeners.forEach((listener) => listener(HOST)),
    /** Lets what was asked be answered, and nothing more. */
    settled: () => new Promise<void>((resolve) => void setImmediate(resolve)),
  };
}

describe('the work of a host before an update', () => {
  it('does not wait when nothing is at work', async () => {
    const r = rig([]);
    r.begin();
    await r.ended().toBe('free');
    expect(r.waits).not.toHaveBeenCalled();
    expect(await r.idle.works(HOST)).toBe(false);
  });

  it('asks again from time to time, and at once when the link changes', async () => {
    const r = rig(['run_a']);
    expect(await r.idle.works(HOST)).toBe(true);
    r.begin();
    await r.settled();
    expect(r.step).toHaveBeenLastCalledWith('waiting', null);
    r.now.runs = [];
    r.clock.advance(14_999);
    await r.settled();
    r.now.runs = ['run_b'];
    r.clock.advance(1);
    await r.settled();
    r.now.runs = [];
    r.changed();
    await r.ended().toBe('free');
    expect(r.now.stops).toBe(0);
  });

  it('stops the runs when a person changes their mind while it waits', async () => {
    const r = rig(['run_a']);
    r.begin();
    await r.settled();
    r.now.onStop = () => (r.now.runs = []);
    r.turn.stopRuns = true;
    r.idle.wake(HOST);
    await r.ended().toBe('free');
    expect(r.step).toHaveBeenLastCalledWith('stop_runs', null);
    expect(r.now.stops).toBe(1);
  });

  it('gives up after a minute when a run does not stop', async () => {
    const r = rig(['run_a']);
    r.turn.stopRuns = true;
    r.begin();
    for (let second = 0; second < 62; second += 1) {
      await r.settled();
      r.clock.advance(1_000);
    }
    await r.ended().toMatchObject({ code: 'host.busy' });
  });

  it('takes a link that does not answer for no answer, and goes on when it is known to be down', async () => {
    const r = rig(new KodaError('host.offline'));
    expect(await r.idle.works(HOST)).toBe(false);
    r.begin();
    await r.settled();
    r.now.linked = false;
    r.changed();
    await r.settled();
    expect(r.waits).toHaveBeenCalledTimes(2);
    r.now.state = 'core_down';
    r.changed();
    await r.ended().toBe('free');
  });

  it('repairs a Core that nobody can ask, and ends with the one who waits', async () => {
    const r = rig([]);
    r.now.linked = false;
    r.begin();
    await r.settled();
    r.turn.repair = true;
    r.idle.wake(HOST);
    await r.ended().toBe('free');
    const gone = rig(['run_a']);
    gone.begin();
    await gone.settled();
    gone.over.abort(new KodaError('rpc.cancelled'));
    await gone.ended().toMatchObject({ code: 'rpc.cancelled' });
  });
});
