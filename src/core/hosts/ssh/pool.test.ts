import { describe, expect, it } from 'vitest';
import { FakeClock, isKodaError } from '../../kernel';
import type { ChannelClass } from '../ports';
import type { SshConnection } from './connection';
import { CHANNEL_LIMITS, createChannelPool } from './pool';

/** A connection that opens `sessions` channels and refuses the next, as OpenSSH does. */
function fakeConnection(sessions = 10) {
  let end: () => void = () => undefined;
  let open = true;
  const closed = new Promise<void>((resolve) => (end = resolve));
  let used = 0;
  let refusals = 0;
  return {
    connection: {
      closed,
      isOpen: () => open,
      end: () => {
        open = false;
        end();
      },
    } as SshConnection,
    start(): () => void {
      if (used >= sessions) {
        refusals += 1;
        throw new Error('(SSH) Channel open failure: open failed');
      }
      used += 1;
      return () => (used -= 1);
    },
    used: () => used,
    refusals: () => refusals,
  };
}
type Fake = ReturnType<typeof fakeConnection>;

const settle = async () => {
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
};
const codeOf = (error: unknown) => (isKodaError(error) ? error.code : String(error));

function setup(sessions = 10, extra = 4) {
  const clock = new FakeClock();
  const fakes: Fake[] = [fakeConnection(sessions)];
  const byConnection = (connection: SshConnection) =>
    fakes.find((fake) => fake.connection === connection);
  const pool = createChannelPool({
    first: (fakes[0] as Fake).connection,
    clock,
    more: () => {
      if (fakes.length > extra) return Promise.reject(new Error('no more'));
      const fake = fakeConnection(sessions);
      fakes.push(fake);
      return Promise.resolve(fake.connection);
    },
    onUse: () => undefined,
  });
  const results: (string | (() => void))[] = [];
  const open = (kind: ChannelClass, signal?: AbortSignal, passing = false) => {
    const at = results.push('waiting') - 1;
    void pool
      .open(
        kind,
        (connection, ended) => {
          const done = byConnection(connection)?.start();
          return Promise.resolve(() => {
            done?.();
            ended();
          });
        },
        signal,
        passing,
      )
      .then(
        (close) => (results[at] = close),
        (error: unknown) => (results[at] = codeOf(error)),
      );
    return at;
  };
  const close = (at: number) => {
    const result = results[at];
    if (typeof result === 'function') result();
  };
  const state = (at: number) => (typeof results[at] === 'function' ? 'open' : results[at]);
  return { clock, fakes, pool, open, close, state };
}

describe('the channels of a host', () => {
  it('keeps two for a stop and spreads long ones over more connections', async () => {
    const { fakes, open, state } = setup();
    const long = Array.from({ length: 6 }, () => open('long'));
    const short = Array.from({ length: 2 }, () => open('short'));
    await settle();
    expect(fakes).toHaveLength(1);
    const waits = open('short');
    await settle();
    // Short work waits. It opens no connection by itself.
    expect([state(waits), fakes.length]).toEqual(['waiting', 1]);
    const stops = [open('control'), open('control')];
    const seventh = open('long');
    await settle();
    expect([...long, ...short, ...stops, seventh, waits].map(state)).toEqual(
      Array.from({ length: 12 }, () => 'open'),
    );
    expect(fakes.map((fake) => fake.used())).toEqual([10, 2]);
  });

  it('opens four connections at most, then says that the host is busy after 30 s', async () => {
    const { clock, fakes, open, close, state } = setup();
    const all = Array.from({ length: 25 }, () => open('long'));
    await settle();
    expect(fakes).toHaveLength(CHANNEL_LIMITS.connections);
    expect(all.filter((at) => state(at) === 'open')).toHaveLength(24);
    clock.advance(29_999);
    await settle();
    expect(state(24)).toBe('waiting');
    clock.advance(1);
    await settle();
    expect(state(24)).toBe('host.busy');
    const next = open('long');
    close(3);
    await settle();
    expect(state(next)).toBe('open');
  });

  it('works with `MaxSessions 2`, slower, and takes a refusal for no lost link', async () => {
    const { fakes, open, close, state } = setup(2);
    const all = Array.from({ length: 6 }, () => open('short'));
    await settle();
    // One of two stays free on the first connection. The others give both.
    expect(all.map(state).filter((one) => one === 'open').length).toBeGreaterThanOrEqual(5);
    all.forEach((at) => close(at));
    await settle();
    expect(all.map(state)).toEqual(all.map(() => 'open'));
    const refused = fakes.map((fake) => fake.refusals());
    all.forEach((at) => close(at));
    const stop = open('control');
    const again = Array.from({ length: 3 }, () => open('short'));
    await settle();
    expect(state(stop)).toBe('open');
    expect(again.map(state)).toEqual(['open', 'open', 'open']);
    // The limit is learned once.
    expect(fakes.map((fake) => fake.refusals())).toEqual(refused);
  });

  it('ends the wait of a stopped call, and all waits when the connection ends', async () => {
    const { fakes, pool, open, state } = setup(10, 0);
    Array.from({ length: 6 }, () => open('long'));
    const stop = new AbortController();
    const stopped = open('long', stop.signal);
    const waiting = open('long');
    await settle();
    expect(pool.used()).toBe(8);
    stop.abort();
    pool.end();
    await settle();
    expect(state(stopped)).toBe('rpc.cancelled');
    expect(state(waiting)).toBe('host.offline');
    expect(state(open('short'))).toBe('waiting');
    await settle();
    expect(state(8)).toBe('host.offline');
    expect(fakes[0]?.connection.isOpen()).toBe(false);
  });

  it('gives a server that opens no session at all one try', async () => {
    const { fakes, open, state } = setup(0);
    const only = open('short');
    await settle();
    expect(state(only)).toBe('host.busy');
    expect(fakes[0]?.refusals()).toBe(1);
  });

  it('counts no session that only looks at the host, and gives it a place like any other', async () => {
    const { pool, open, close, state } = setup(3, 0);
    const looks = open('short', undefined, true);
    await settle();
    expect([state(looks), pool.used()]).toEqual(['open', 0]);
    const work = open('control');
    const more = open('control');
    const waits = open('short', undefined, true);
    await settle();
    expect([state(work), state(more), state(waits), pool.used()]).toEqual([
      'open',
      'open',
      'waiting',
      2,
    ]);
    [looks, work, more].forEach(close);
    await settle();
    expect([state(waits), pool.used()]).toEqual(['open', 0]);
  });
});
