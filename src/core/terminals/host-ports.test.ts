import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Readable } from 'node:stream';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import { createDomainBus } from '../kernel';
import { createRedactor } from '../secrets';
import type { OwnedListener, ProcessHandle, Workspace } from '../workspace';
import { monitorHostPorts } from './host-ports';

const POLL_MS = 5_000;
let t: MigratedTestDb;
beforeEach(() => {
  t = migratedTestDb();
});
afterEach(() => t.close());

/** Hosts in memory. `servers` are what the programs of a host listen on. */
function fixture() {
  const id = t.ids.next('hst');
  const tab = t.ids.next('trm');
  const worktreeId = t.ids.next('wtr');
  let link = new AbortController();
  const state = { servers: [] as OwnedListener[], panes: '', silent: false };
  const asked = vi.fn();
  const answer = (text: string): ProcessHandle => ({
    pid: 1,
    pgid: 1,
    output: Readable.from([text]),
    write: vi.fn(),
    endInput: vi.fn(),
    kill: vi.fn(),
    exited: Promise.resolve({ exitCode: 0, signal: null }),
  });
  const workspace: Partial<Workspace> = {
    exec: () => Promise.resolve(answer(state.panes)),
    listListeningPorts(pids = [], found) {
      asked(pids);
      if (state.silent) return new Promise(() => undefined);
      for (const server of state.servers) if (pids.includes(server.pid)) found?.(server);
      return Promise.resolve([]);
    },
  };
  const domainBus = createDomainBus();
  const told = vi.fn();
  domainBus.on('ports.changed', told);
  const changed = vi.fn();
  const monitor = monitorHostPorts(
    {
      ...t,
      domainBus,
      redactor: createRedactor(),
      workspace: () => workspace as Workspace,
      hosts: {
        connection: () => (link.signal.aborted ? undefined : { tmux: true, signal: link.signal }),
        onConnected: () => () => undefined,
      },
    },
    changed,
  );
  const settle = () => new Promise<void>((resolve) => setImmediate(() => setImmediate(resolve)));
  return {
    id,
    tab,
    worktreeId,
    state,
    asked,
    told,
    changed,
    monitor,
    settle,
    async pass(ms = POLL_MS) {
      t.clock.advance(ms);
      await settle();
    },
    cut: () => {
      link.abort();
    },
    connect: () => {
      link = new AbortController();
    },
  };
}
const server = (pid: number, port: number, label = 'node'): OwnedListener => ({ pid, port, label });
const row = (port: number, pid: number, label = 'node') => ({
  port,
  pid,
  label,
  state: 'listening',
});

describe('what listens on a host (L24b §5.9)', () => {
  it('asks for the programs of the tabs every 5 s, and tells what changed', async () => {
    const f = fixture();
    const view = { hostId: f.id, worktreeId: f.worktreeId };
    f.state.servers = [server(40, 5_173, 'vite'), server(999, 22, 'sshd')];
    f.monitor.add(f.tab, 40, view, false);
    await f.settle();
    await f.pass();
    const sample = { hostId: f.id, worktreeId: f.worktreeId, ports: [row(5_173, 40, 'vite')] };
    expect(f.monitor.listeners()).toEqual([sample]);
    expect(f.told).toHaveBeenCalledExactlyOnceWith(sample);
    await f.pass();
    expect(f.told).toHaveBeenCalledOnce();
    expect(f.changed).toHaveBeenCalledOnce();
    f.state.servers = [];
    await f.pass();
    expect(f.told).toHaveBeenLastCalledWith({ ...sample, ports: [] });
    expect(f.monitor.listeners()).toEqual([]);
  });

  it('looks below the panes of tmux and not below the program that shows them', async () => {
    const f = fixture();
    f.state.panes = `koda-${f.tab} 71\nkoda-${f.tab} 72\nmine 73\n`;
    f.state.servers = [server(40, 1), server(72, 3_000), server(73, 3_001)];
    f.monitor.add(f.tab, 40, { hostId: f.id }, true);
    await f.settle();
    await f.pass();
    expect(f.asked).toHaveBeenLastCalledWith([71, 72]);
    expect(f.monitor.listeners()).toEqual([{ hostId: f.id, ports: [row(3_000, 72)] }]);
  });

  it('knows nothing of a host that is away, and never asks for it', async () => {
    const f = fixture();
    f.state.servers = [server(40, 3_000)];
    f.monitor.add(f.tab, 40, { hostId: f.id }, false);
    await f.settle();
    await f.pass();
    expect(f.monitor.listeners()).toHaveLength(1);
    f.cut();
    f.asked.mockClear();
    await f.pass();
    expect(f.monitor.listeners()).toEqual([]);
    expect(f.asked).not.toHaveBeenCalled();
    f.connect();
    await f.pass();
    expect(f.monitor.listeners()).toHaveLength(1);
  });

  it('waits for no answer of one host, neither for another nor at the end', async () => {
    const f = fixture();
    f.state.silent = true;
    f.monitor.add(f.tab, 40, { hostId: f.id }, false);
    await f.settle();
    expect(f.asked).toHaveBeenCalledOnce();
    f.state.silent = false;
    f.state.servers = [server(41, 3_000)];
    const other = t.ids.next('hst');
    f.monitor.add(t.ids.next('trm'), 41, { hostId: other }, false);
    await f.pass();
    expect(f.monitor.listeners()).toEqual([{ hostId: other, ports: [row(3_000, 41)] }]);
    f.monitor.close();
    f.told.mockClear();
    f.state.servers = [];
    await f.pass();
    expect(f.told).not.toHaveBeenCalled();
  });

  it('forgets a host with its last tab, and no slow answer brings it back', async () => {
    const f = fixture();
    f.state.servers = [server(40, 3_000)];
    const tab = f.monitor.add(f.tab, 40, { hostId: f.id }, false);
    await f.settle();
    await f.pass();
    tab.remove();
    await f.pass();
    expect(f.monitor.listeners()).toEqual([]);
    f.asked.mockClear();
    await f.pass();
    await f.pass();
    expect(f.asked).not.toHaveBeenCalled();
  });
});
