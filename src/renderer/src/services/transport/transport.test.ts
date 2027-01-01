import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KodaError } from '@koda/contracts/errors';
import type { KodaClient } from '@koda/contracts/rpc';
import { createMockCore } from '../mock-core';
import { createLoopbackTransport } from './loopback';
import { selectTransport } from './select';
import { WS_BACKOFF_MS, backoffDelay } from './retrying-transport';

const params = (search: string) => new URLSearchParams(search);

describe('selectTransport (L30 §5.1)', () => {
  it('L30 AC 3: the web target is mock without parameters and with ?core=ws://x', () => {
    expect(selectTransport('web', params(''))).toBe('mock');
    expect(selectTransport('web', params('core=ws://x'))).toBe('mock');
    expect(selectTransport('web', params('core=attach'))).toBe('ws');
  });

  it('L30 AC 3: the desktop target ignores ?core', () => {
    expect(selectTransport('desktop', params(''))).toBe('ipc');
    expect(selectTransport('desktop', params('core=attach'))).toBe('ipc');
    expect(selectTransport('desktop', params('core=ws://x'))).toBe('ipc');
  });

  it('the PWA is always ws', () => {
    expect(selectTransport('pwa', params(''))).toBe('ws');
  });
});

describe('ws backoff (L30 §4.1)', () => {
  it('follows 0.5, 1, 2, 4, 8, 15 s with ±20 % jitter and caps at 15 s', () => {
    expect(WS_BACKOFF_MS).toEqual([500, 1_000, 2_000, 4_000, 8_000, 15_000]);
    expect(backoffDelay(0, () => 0)).toBe(400);
    expect(backoffDelay(0, () => 1)).toBe(600);
    expect(backoffDelay(20, () => 0.5)).toBe(15_000);
  });
});

/** A client whose `system.ping` never answers until released. */
function stalledClient(): { client: KodaClient; release: () => void } {
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const client = {
    system: {
      ping: async () => {
        await gate;
        return { ok: true, at: new Date(0).toISOString() };
      },
    },
  } as unknown as KodaClient;
  return { client, release };
}

describe('guarded link (L30 §4.1, DynamicLink)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('L30 AC 5: closing the port rejects in-flight calls with core.unavailable', async () => {
    const transport = createLoopbackTransport();
    const { client } = stalledClient();
    transport.open(client, 1);
    const call = transport.client.system.ping({});
    const failure = call.catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(0);
    transport.close();
    const error = await failure;
    expect(error).toBeInstanceOf(KodaError);
    expect((error as KodaError).code).toBe('core.unavailable');
  });

  it('L30 AC 5: a call issued with no port open resolves after a port arrives', async () => {
    const transport = createLoopbackTransport();
    const core = createMockCore({ params: params('live=off') });
    let settled = false;
    const call = transport.client.system.ping({ nonce: 'n1' }).then((value) => {
      settled = true;
      return value;
    });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(settled).toBe(false);
    transport.open(core.client, 1);
    await expect(call).resolves.toMatchObject({ ok: true, nonce: 'n1' });
  });

  it('a call aborted while waiting for a port rejects rpc.cancelled', async () => {
    const transport = createLoopbackTransport();
    const controller = new AbortController();
    const call = transport.client.system.ping({}, { signal: controller.signal });
    const failure = call.catch((error: unknown) => error);
    controller.abort();
    expect(((await failure) as KodaError).code).toBe('rpc.cancelled');
  });

  it('reports open and close in that order to link listeners', () => {
    const transport = createLoopbackTransport();
    const events: string[] = [];
    transport.onLink((event) => events.push(event.type));
    const core = createMockCore({ params: params('live=off') });
    transport.open(core.client, 1);
    transport.open(core.client, 2);
    transport.close();
    expect(events).toEqual(['open', 'close', 'open', 'close']);
    expect(transport.isOpen()).toBe(false);
  });
});
