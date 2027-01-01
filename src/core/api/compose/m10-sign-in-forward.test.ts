import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { createDomainBus, KodaError } from '../../kernel';
import { hostTerminals } from './m10-terminals';
import type { HostLinks } from './m10-hosts';
import type { Kernel } from './types';

/** The port of a sign-in on a host, on this computer (L20 §5.13.5). */

let t: MigratedTestDb;
beforeEach(() => {
  t = migratedTestDb();
});
afterEach(() => t.close());

function fixture() {
  const lend = vi.fn<HostLinks['forwards']['lend']>();
  const hosts = { links: { onStatus: () => () => undefined }, rows: {}, forwards: { lend } };
  const { signInForward } = hostTerminals(
    { ...t, domainBus: createDomainBus() } as unknown as Kernel,
    hosts as unknown as HostLinks,
    { meet: vi.fn(), workspaceOf: vi.fn() },
  );
  const cancel = new AbortController();
  const link = new AbortController();
  const request = {
    flowId: 'flow',
    hostId: t.ids.next('hst'),
    port: 1_455,
    address: '127.0.0.1',
    signal: cancel.signal,
    connection: link.signal,
  } as unknown as Parameters<typeof signInForward>[0];
  return { lend, signInForward, request, cancel, link };
}

it('L20 §5.13.5: borrows the same number here, for one sign-in of one connection', async () => {
  const { lend, signInForward, request, link } = fixture();
  const close = vi.fn(() => Promise.resolve());
  lend.mockResolvedValue({ localPort: 1_455, close } as never);
  const forward = await signInForward(request);
  expect(forward).toMatchObject({ bound: true, localAddress: '127.0.0.1', localPort: 1_455 });
  expect(forward.request).toBe(request);
  const { signal, ...asked } = lend.mock.calls[0]?.[0] ?? {};
  const { hostId } = request;
  expect(asked).toEqual({
    hostId,
    remotePort: 1_455,
    remoteHost: '127.0.0.1',
    exact: true,
    owner: 'sign-in',
  });
  expect(signal?.aborted).toBe(false);
  link.abort();
  expect(signal?.aborted).toBe(true);
});

it('L20 §5.13.5: says that the port is taken here, and keeps every other reason', async () => {
  const { lend, signInForward, request } = fixture();
  lend.mockRejectedValueOnce(new KodaError('host.local_port_unavailable'));
  await expect(signInForward(request)).rejects.toMatchObject({
    code: 'runtime.sign_in_port_busy',
    messageRef: { params: { port: 1_455 } },
  });
  lend.mockRejectedValueOnce(new KodaError('host.offline'));
  await expect(signInForward(request)).rejects.toMatchObject({ code: 'host.offline' });
});
