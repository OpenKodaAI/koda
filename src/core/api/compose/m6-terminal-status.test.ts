import { expect, it, vi } from 'vitest';
import { testKernel } from '../../kernel/testing';
import { terminalStatus } from './m6-terminal-status';

it('L20 AC 18 / L22 §5.4: list local listening ports once, retain worktree context and cap sorted rows', () => {
  const { ids } = testKernel();
  const worktreeId = ids.next('wtr');
  const rows = Array.from({ length: 55 }, (_, i) => ({
    port: 1055 - i,
    label: 'server',
    pid: 30,
    state: 'listening' as const,
  }));
  const view = terminalStatus(
    {
      activeCount: () => 2,
      onPortsChanged: vi.fn(),
      listeners: () => [
        { worktreeId, ports: rows },
        { ports: [...rows, { port: 123, label: 'stale', state: 'unavailable' }] },
      ],
    },
    (id) => (id === worktreeId ? 'fix' : undefined),
  );
  expect(view.activeCount()).toBe(2);
  const ports = view.ports();
  expect(ports).toHaveLength(50);
  expect(ports?.[0]).toEqual({ port: 1001, label: 'server · fix', pid: 30, hostId: null });
  expect(ports?.at(-1)?.port).toBe(1050);
});

it('L22 AC 11: names the worktree of a port and lists IPv4 and IPv6 once, without a probe', () => {
  const { ids } = testKernel();
  const worktreeId = ids.next('wtr');
  const listeners = vi.fn(() => [
    {
      worktreeId,
      ports: [
        { port: 5173, label: 'vite', pid: 7, state: 'listening' as const },
        { port: 5173, label: 'vite', pid: 7, state: 'listening' as const },
      ],
    },
  ]);
  const view = terminalStatus({ activeCount: () => 1, onPortsChanged: vi.fn(), listeners }, (id) =>
    id === worktreeId ? 'login-fix' : undefined,
  );
  expect(listeners).not.toHaveBeenCalled();
  expect(view.ports()).toEqual([{ port: 5173, label: 'vite · login-fix', pid: 7, hostId: null }]);
  expect(listeners).toHaveBeenCalledOnce();
});

it('L20 §5.14: the ports of a host are in the same list, with its name and where they are open here', () => {
  const { ids } = testKernel();
  const hostId = ids.next('hst');
  const worktreeId = ids.next('wtr');
  const listening = (port: number, label: string) => ({ port, label, state: 'listening' as const });
  const open = (
    remotePort: number,
    remoteHost = '127.0.0.1',
    state: 'open' | 'closed' = 'open',
  ) => ({
    hostId,
    remoteHost,
    remotePort,
    state,
    localUrl: `http://127.0.0.1:${(remotePort + 10_000).toString()}`,
  });
  const view = terminalStatus(
    {
      activeCount: () => 1,
      onPortsChanged: vi.fn(),
      // Windows and macOS answer null while they cannot look.
      listeners: () => null,
      hostListeners: () => [
        { hostId, worktreeId, ports: [listening(5173, 'vite'), listening(5174, 'node')] },
      ],
    },
    (id) => (id === worktreeId ? 'fix' : undefined),
    {
      nameOf: (id) => (id === hostId ? 'studio' : undefined),
      forwards: () => [open(5173), open(8080), open(5174, '::1', 'closed'), open(80, '10.0.0.7')],
    },
  );
  const seen = { pid: null, hostId };
  expect(view.ports()).toEqual([
    { ...seen, port: 5173, label: 'studio · vite · fix', localUrl: 'http://127.0.0.1:15173' },
    { ...seen, port: 5174, label: 'studio · node · fix' },
    { ...seen, port: 8080, label: 'studio', localUrl: 'http://127.0.0.1:18080' },
  ]);
});
