import { describe, expect, it, vi } from 'vitest';
import { listenForCorePorts } from './port-listener';

function fakeWindow(origin = 'app://koda') {
  const target = new EventTarget() as EventTarget & { location: { origin: string } };
  target.location = { origin };
  return target as unknown as Window;
}

function fakePort() {
  return { close: vi.fn() } as unknown as MessagePort & { close: ReturnType<typeof vi.fn> };
}

function post(
  target: Window,
  init: { data: unknown; origin?: string; source?: unknown; port?: MessagePort },
) {
  const event = Object.assign(new Event('message'), {
    data: init.data,
    origin: init.origin ?? 'app://koda',
    source: 'source' in init ? init.source : target,
    ports: init.port ? [init.port] : [],
  });
  target.dispatchEvent(event);
}

const message = (coreEpoch: number) => ({ type: 'koda:core-port', clientId: 'c', coreEpoch });

describe('listenForCorePorts (L30 §10.4)', () => {
  it('L30 AC 4: accepts a port from its own window and origin', () => {
    const target = fakeWindow();
    const onPort = vi.fn();
    listenForCorePorts(target, onPort);
    const port = fakePort();
    post(target, { data: message(1), port });
    expect(onPort).toHaveBeenCalledWith({ port, clientId: 'c', coreEpoch: 1 });
  });

  it('L01 AC 21 / L30 AC 4: ignores a core port posted from a different window', () => {
    const target = fakeWindow();
    const onPort = vi.fn();
    listenForCorePorts(target, onPort);
    post(target, { data: message(1), port: fakePort(), source: {} });
    expect(onPort).not.toHaveBeenCalled();
  });

  it('L30 AC 4: ignores other origins and malformed messages', () => {
    const target = fakeWindow();
    const onPort = vi.fn();
    listenForCorePorts(target, onPort);
    post(target, { data: message(1), port: fakePort(), origin: 'https://evil.example' });
    post(target, { data: { type: 'other' }, port: fakePort() });
    post(target, { data: message(1) });
    expect(onPort).not.toHaveBeenCalled();
  });

  it('L30 AC 4: closes a port from an older Core epoch and stops when disposed', () => {
    const target = fakeWindow();
    const onPort = vi.fn();
    const stop = listenForCorePorts(target, onPort);
    post(target, { data: message(2), port: fakePort() });
    const stale = fakePort();
    post(target, { data: message(1), port: stale });
    expect(stale.close).toHaveBeenCalled();
    expect(onPort).toHaveBeenCalledTimes(1);
    stop();
    post(target, { data: message(3), port: fakePort() });
    expect(onPort).toHaveBeenCalledTimes(1);
  });
});
