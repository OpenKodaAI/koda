import { expect, it, vi } from 'vitest';
import { forwarded } from '../../../../test/fixtures/m6-forward';
import { KodaError, type KodaErrorCode } from '../../kernel';
import { testKernel } from '../../kernel/testing';
import { hostBridges, type HostBridgeDeps, type HostBridgeOwner } from './m10-host-bridge';
import type { Kernel } from './types';

/** The start of a CLI on a host whose server answers otherwise than its probe said (L24b §5.31). */

function there(kind: 'claude-cli' | 'codex', listen: () => Promise<never>) {
  const { deps } = forwarded(kind);
  const folder = '/home/ada/.koda/n/ns/run/rts/prc_1';
  const programs = {
    open: vi.fn(() => Promise.resolve({ folder, socketPath: '/home/ada/.koda/n/ns/d/1/s' })),
    listen: vi.fn(listen),
    close: vi.fn(() => Promise.resolve()),
  };
  const refuse = vi.fn();
  const bridges = hostBridges(
    testKernel() as unknown as Kernel,
    {
      hosts: {
        rows: { find: () => ({ namespace: deps.namespace }) },
        drivers: { of: () => ({ driver: () => Promise.resolve({ programs }) }) },
      },
      machines: { refuse, unbridged: () => null },
      files: { wroteBy: () => undefined },
      runs: {},
    } as unknown as HostBridgeDeps,
  );
  const base = {
    argv: [kind] as [string, ...string[]],
    env: {},
    mediation: kind === 'codex' ? ('handler' as const) : ('helper' as const),
    revision: '1',
    oneShot: false,
    sandboxed: false,
    fullAccessAuthorized: false,
  };
  const owner = { ...deps, attached: () => true } as unknown as HostBridgeOwner;
  // The folder is one of the host, also where the desktop is a Windows computer.
  const start = {
    ...deps.start,
    workspace: { ...deps.start.workspace, platform: 'linux' },
  } as const;
  return { open: () => bridges(start, base as never, owner), programs, refuse };
}
const fails = (code: KodaErrorCode) => () => Promise.reject(new KodaError(code));

it('L05 §5.14.2: both refused at the start is remembered, and the start is done again', async () => {
  const s = there('claude-cli', fails('host.forwarding_denied'));
  await expect(s.open()).rejects.toMatchObject({ code: 'runtime.bridge_forward_refused' });
  expect(s.programs.listen.mock.calls.map((call: unknown[]) => call[1])).toEqual([
    'socket',
    'port',
  ]);
  expect(s.refuse).toHaveBeenCalledOnce();
  expect(s.programs.close).toHaveBeenCalledOnce();
});

it('L05 §5.14.2: only a refusal leads to the next way, and a fault blocks the start', async () => {
  const s = there('codex', fails('host.unreachable'));
  await expect(s.open()).rejects.toBeInstanceOf(KodaError);
  expect(s.programs.listen).toHaveBeenCalledOnce();
  expect(s.refuse).not.toHaveBeenCalled();
  expect(s.programs.close).toHaveBeenCalledOnce();
});
