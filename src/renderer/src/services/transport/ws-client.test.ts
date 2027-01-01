import { describe, expect, it } from 'vitest';
import type { LinkEvent } from './types';
import { createWsTransport, type AttachInfo } from './ws-client';

/** A WebSocket stand-in: records sends, lets the test fire `open` and `close`. */
class FakeSocket extends EventTarget {
  readyState = 0;
  readonly sent: unknown[] = [];
  constructor(readonly url: string) {
    super();
  }
  send(data: unknown): void {
    this.sent.push(data);
  }
  close(): void {
    this.fireClose(1000);
  }
  fireOpen(): void {
    this.readyState = 1;
    this.dispatchEvent(new Event('open'));
  }
  fireClose(code: number): void {
    this.readyState = 3;
    const event = new Event('close') as Event & { code: number };
    event.code = code;
    this.dispatchEvent(event);
  }
}

const manualTimers = () => {
  const pending: (() => void)[] = [];
  return {
    pending,
    timers: {
      setTimeout: (fn: () => void) => pending.push(fn),
      clearTimeout: () => undefined,
      now: () => 0,
    },
  };
};

function setup(info: AttachInfo | undefined) {
  const sockets: FakeSocket[] = [];
  const events: LinkEvent[] = [];
  let fetches = 0;
  const { timers, pending } = manualTimers();
  const transport = createWsTransport({
    attachInfo: () => {
      fetches += 1;
      return Promise.resolve(info);
    },
    openSocket: (url) => {
      const socket = new FakeSocket(url);
      sockets.push(socket);
      return socket as unknown as WebSocket;
    },
    timers,
    random: () => 0.5,
  });
  transport.onLink((event) => events.push(event));
  return { transport, sockets, events, pending, fetches: () => fetches };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('?core=attach transport (L30 §5.1 rule 2, L01 §5.13)', () => {
  it('opens the url from /__koda/attach and sends the token as the first message', async () => {
    const { sockets, events, transport } = setup({ url: 'ws://127.0.0.1:7317/rpc', token: 'tok' });
    await flush();
    const [socket] = sockets;
    expect(socket?.url).toBe('ws://127.0.0.1:7317/rpc');
    socket?.fireOpen();
    expect(socket?.sent[0]).toBe('tok');
    expect(events).toEqual([{ type: 'open' }]);
    expect(transport.isOpen()).toBe(true);
    transport.dispose();
  });

  it('shows "Dev Core not available" when the endpoint is missing (a static build)', async () => {
    const { sockets, events } = setup(undefined);
    await flush();
    expect(sockets).toEqual([]);
    expect(events).toEqual([{ type: 'refused', reason: 'unavailable' }]);
  });

  it('a 4403 close is final; another close reconnects with a fresh token', async () => {
    const refused = setup({ url: 'ws://127.0.0.1:7317/rpc', token: 'tok' });
    await flush();
    refused.sockets[0]?.fireOpen();
    refused.sockets[0]?.fireClose(4403);
    expect(refused.events.at(-1)).toEqual({ type: 'refused', reason: 'unpaired' });
    expect(refused.pending).toHaveLength(0);

    const dropped = setup({ url: 'ws://127.0.0.1:7317/rpc', token: 'tok' });
    await flush();
    dropped.sockets[0]?.fireOpen();
    dropped.sockets[0]?.fireClose(1006);
    expect(dropped.events.at(-1)).toEqual({ type: 'close' });
    dropped.pending.shift()?.();
    await flush();
    expect(dropped.fetches()).toBe(2);
    expect(dropped.sockets).toHaveLength(2);
  });
});
