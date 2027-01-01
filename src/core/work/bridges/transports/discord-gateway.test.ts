import { beforeEach, describe, expect, it } from 'vitest';
import { FakeClock, KodaError } from '../../../kernel';
import type { TransportHost } from '../ports';
import { connectGateway, type GatewayEnd, type Session } from './discord-gateway';

type GuardedSocket = Awaited<ReturnType<TransportHost['sockets']['open']>>;

/**
 * A socket with the contract of `wrap` in provider-net/connections/socket.ts: `send` throws
 * `net.unreachable` unless the socket is open, `close` only begins the closing handshake, and
 * `messages` ends when the peer has closed.
 */
function fakeSocket() {
  const waiting: string[] = [];
  let wake: (() => void) | undefined;
  let state = 'open' as 'open' | 'closing' | 'closed';
  let done: (code: number) => void = () => {};
  const sent: { op: number; d: unknown }[] = [];
  const socket: GuardedSocket = {
    messages: (async function* () {
      for (;;) {
        const next = waiting.shift();
        if (next !== undefined) yield next;
        else if (state === 'closed') return;
        else await new Promise<void>((resolve) => (wake = resolve));
      }
    })(),
    closed: new Promise<number>((resolve) => (done = resolve)),
    send(text) {
      if (state !== 'open') throw new KodaError('net.unreachable');
      sent.push(JSON.parse(text) as { op: number; d: unknown });
    },
    close() {
      if (state === 'open') state = 'closing';
    },
  };
  return {
    socket,
    beats: () => sent.filter(({ op }) => op === 1).length,
    state: () => state,
    push(payload: unknown) {
      waiting.push(JSON.stringify(payload));
      wake?.();
    },
    /** The close frame of Discord is here, and the connection has not ended yet. */
    closing() {
      state = 'closing';
    },
    closed(code: number) {
      state = 'closed';
      done(code);
      wake?.();
    },
  };
}
const turn = () => new Promise((resolve) => setImmediate(resolve));
const BEAT = 41_250;
const SESSION: Session = { id: 's1', url: 'wss://gateway-us-east1-b.discord.gg', sequence: 7 };

let clock: FakeClock;
let peer: ReturnType<typeof fakeSocket>;
let ended: Promise<GatewayEnd>;

beforeEach(async () => {
  clock = new FakeClock();
  peer = fakeSocket();
  const host = {
    api: { token: () => Promise.resolve('token') },
    sockets: { open: () => Promise.resolve(peer.socket) },
    clock,
    random: () => 0.5,
  } as unknown as TransportHost;
  ended = connectGateway(
    host,
    SESSION,
    { ready: () => undefined, message: () => undefined },
    new AbortController().signal,
  );
  peer.push({ op: 10, d: { heartbeat_interval: BEAT } });
  await turn();
});

describe('L18 §5.14: a heartbeat of Discord that comes due while the connection ends (R5753)', () => {
  it('L18 §5.14: after a request to reconnect none is due, and the session is resumed', async () => {
    clock.advance(BEAT / 2 - 125);
    peer.push({ op: 7, d: null });
    await turn();
    // With the real clock the callback is a `setTimeout`: what it throws ends the Core.
    expect(() => clock.advance(BEAT * 3)).not.toThrow();
    expect({ beats: peer.beats(), timers: clock.pendingTimers() }).toEqual({ beats: 0, timers: 0 });
    peer.closed(4_900);
    await expect(ended).resolves.toEqual({ code: null, session: SESSION });
  });

  it('L18 §5.14: when Discord closes first, the heartbeat ends the connection and throws nothing', async () => {
    peer.closing();
    expect(() => clock.advance(BEAT)).not.toThrow();
    expect(clock.pendingTimers()).toBe(0);
    peer.closed(1_001);
    await expect(ended).resolves.toEqual({ code: null, session: SESSION });
  });

  it('L18 §5.14: what still arrives while the connection is being left starts and sends nothing', async () => {
    peer.push({ op: 7, d: null });
    peer.push({ op: 1, d: null });
    peer.push({ op: 10, d: { heartbeat_interval: BEAT } });
    await turn();
    clock.advance(BEAT * 2);
    expect({ beats: peer.beats(), timers: clock.pendingTimers() }).toEqual({ beats: 0, timers: 0 });
    peer.closed(4_900);
    await expect(ended).resolves.toEqual({ code: null, session: SESSION });
  });

  it('L18 §5.14: control: an open connection gets each heartbeat, and one without an answer is left', async () => {
    clock.advance(BEAT / 2);
    peer.push({ op: 11, d: null });
    await turn();
    clock.advance(BEAT);
    expect(peer.beats()).toBe(2);
    // Nobody answers the second one.
    clock.advance(BEAT);
    expect({ beats: peer.beats(), state: peer.state() }).toEqual({ beats: 2, state: 'closing' });
    peer.closed(4_900);
    await expect(ended).resolves.toEqual({ code: null, session: SESSION });
  });
});
