import { EventEmitter } from 'node:events';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createEventStore, createKernelMeta, MIGRATIONS } from '../../db';
import { migratedTestDb } from '../../db/testing';
import { createDomainBus, seededRandom } from '../../kernel';
import { createRedactor } from '../../secrets';
import { createStorage } from '../../storage';
import { createDesktopPtyBridge, PtyCommand } from '../../terminals';
import * as workspace from '../../workspace';
import { fakeHostBridge } from '../testing';
import { terminalStatus } from './m6-terminal-status';
import { kodaPorts } from './runner-web';
import { composeTerminals } from './terminals';
import type { Kernel } from './types';

const owner = { principal: 'local-desktop', clientId: 'desktop' } as const;
const size = { cols: 80, rows: 24 };
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

function desktop() {
  const t = migratedTestDb();
  const meta = createKernelMeta(t);
  t.db.write((tx) => meta.set(tx, 'instance.id', t.ids.ulid()));
  const storage = createStorage({
    ...t,
    meta,
    events: createEventStore(t),
    dataDir: t.dir,
    appVersion: 'test',
    random: seededRandom(3),
    randomToken: () => t.ids.ulid(),
    osTmpDir: t.dir,
    freeDiskBytes: () => undefined,
    migrations: MIGRATIONS,
    bridge: fakeHostBridge({}),
    settings: { backupAuto: () => false, backupKeep: () => 1, workspaceFolder: async () => t.dir },
    restart: { request() {} },
  });
  storage.boot({ uncleanShutdown: false, safeMode: true });
  const pty = createDesktopPtyBridge(t.clock);
  const spawn = vi.spyOn(pty, 'spawn');
  const local = workspace.createLocalWorkspace;
  const sample = vi.fn(async () => [4231]);
  const build = vi.spyOn(workspace, 'createLocalWorkspace').mockImplementation((opts) => ({
    ...local(opts),
    listListeningPorts: sample,
  }));
  const exclude = vi.spyOn(kodaPorts, 'list').mockResolvedValue([]);
  const kernel = {
    ...t,
    domainBus: createDomainBus(),
    config: { dataDir: t.dir },
    ports: { pty, osUser: { homeDir: t.dir } },
    settings: { get: () => 1000 },
  } as unknown as Kernel;
  const sessions = composeTerminals(
    kernel,
    { spawn: vi.fn() },
    storage.blobs,
    createRedactor(),
    vi.fn(),
  );
  const status = terminalStatus(sessions, () => undefined);
  onTestFinished(async () => {
    pty.close();
    await sessions.close();
    build.mockRestore();
    exclude.mockRestore();
    await storage.stop();
    t.close();
  });
  function connect(epoch = 1, reject?: 'write' | 'resize') {
    const events = new EventEmitter();
    const seen: string[] = [];
    let key = 0;
    const reply = (data: object) => events.emit('message', { id: key, ...data });
    const drop = () => events.emit('close');
    pty.attach(
      epoch,
      Object.assign(events, {
        close: vi.fn(),
        postMessage(message: unknown) {
          const cmd = PtyCommand.parse(message);
          seen.push(cmd.op);
          if (cmd.op === reject) throw new Error('port closed');
          if (cmd.op === 'spawn') {
            key = cmd.id;
            reply({ op: 'ready', pid: 42 });
          }
          if (cmd.op === 'snapshot' && seen.filter((op) => op === 'snapshot').length === 1)
            reply({
              op: 'snapshot',
              ticket: cmd.ticket,
              value: { kind: 'snapshot', seq: 1, data: 'header' },
            });
          if (cmd.op === 'kill') reply({ op: 'exit', code: null });
        },
      }),
    );
    return { seen, reply, drop };
  }
  return {
    ...t,
    connect,
    sessions,
    service: sessions.service,
    spawn,
    status,
    sample,
    domainBus: kernel.domainBus,
  };
}

it('L20 AC 17: losing the PTY host preserves the last full screen beyond the replay limit', async () => {
  const f = desktop();
  const host = f.connect();
  const {
    value: { id },
  } = await f.service.createTerminal(size, owner);
  host.reply({ op: 'output', data: 'header' });
  await tick();
  f.clock.advance(3000);
  const saved = () =>
    f.db.conn.prepare('select scrollback_blob_id from terminals where id=?').pluck().get(id);
  await vi.waitFor(() => expect(saved()).toEqual(expect.any(String)));
  const checkpoint = saved();
  for (let i = 0; i < 17; i++) host.reply({ op: 'output', data: 'x'.repeat(65536) });
  await tick();
  expect(host.seen.filter((op) => op === 'ack')).toHaveLength(18);
  host.drop();
  await vi.waitFor(() => expect(f.sessions.current(id)?.state).toBe('exited'));
  expect(saved()).toBe(checkpoint);
  const reader = await f.service.attachTerminal({ id }, owner);
  expect((await reader.next()).value).toMatchObject({
    type: 'snapshot',
    value: { data: 'header' },
  });
  await reader.return?.();
});

it.each(['create', 'restart'] as const)(
  'L20 AC 17: abandoned %s cannot reach the next PTY host',
  async (action) => {
    const f = desktop();
    const ctl = new AbortController();
    const caller = { ...owner, signal: ctl.signal };
    async function start() {
      if (action === 'create') return f.service.createTerminal(size, caller);
      const first = f.connect();
      const {
        value: { id },
      } = await f.service.createTerminal(size, owner);
      await f.service.killTerminal({ id }, owner);
      first.drop();
      return f.service.restartTerminal({ id }, caller);
    }
    const pending = start();
    await vi.waitFor(() => expect(f.spawn).toHaveBeenCalledTimes(action === 'create' ? 1 : 2));
    ctl.abort();
    const next = f.connect(2);
    await expect(pending).rejects.toMatchObject({ code: 'terminal.spawn_failed' });
    expect(next.seen).toEqual([]);
    expect(f.sessions.activeCount()).toBe(0);
  },
);

it('L20 AC 17: a cancelled request reserves no tab even with a connected host', async () => {
  const f = desktop();
  const host = f.connect();
  const caller = { ...owner, signal: AbortSignal.abort() };
  await expect(f.service.createTerminal(size, caller)).rejects.toMatchObject({
    code: 'terminal.spawn_failed',
  });
  expect(host.seen).toEqual([]);
  expect(await f.service.listTerminals({}, owner)).toEqual([]);
});

it.each(['opened', 'returned'])(
  'L20 AC 17: a caller leaving at %s cannot kill a running shell',
  async (when) => {
    const f = desktop();
    const host = f.connect();
    const ctl = new AbortController();
    if (when === 'opened') f.domainBus.on('terminal.opened', () => ctl.abort());
    const {
      value: { id },
    } = await f.service.createTerminal(size, { ...owner, signal: ctl.signal });
    if (when === 'returned') ctl.abort();
    expect(ctl.signal.aborted).toBe(true);
    await tick();
    await f.service.writeTerminal({ id, data: 'input' }, owner);
    expect(host.seen).toEqual(['spawn', 'write']);
  },
);

it('L20 AC 18 / L22 §5.4: release ports and activity while close waits for the last screen', async () => {
  const f = desktop();
  const host = f.connect();
  const {
    value: { id },
  } = await f.service.createTerminal(size, owner);
  await tick();
  expect(f.status.activeCount()).toBe(1);
  expect(f.status.ports()).toMatchObject([{ port: 4231 }]);
  const counts: number[] = [];
  const unsubscribe = f.status.onPortsChanged(() => counts.push(f.status.activeCount()));
  host.reply({ op: 'output', data: 'header' });
  await tick();
  f.clock.advance(3000);
  await vi.waitFor(() => expect(host.seen).toContain('snapshot'));
  host.reply({ op: 'exit', code: 0 });
  await vi.waitFor(() => expect(host.seen.filter((op) => op === 'snapshot')).toHaveLength(2));
  const settled = vi.fn();
  const closing = Promise.resolve(f.service.closeTerminal({ id }, owner)).then(settled);
  await tick();
  expect(settled).not.toHaveBeenCalled();
  expect(f.status.activeCount()).toBe(0);
  expect(f.status.ports()).toEqual([]);
  expect(counts).toContain(0);
  unsubscribe();
  const samples = f.sample.mock.calls.length;
  f.clock.advance(4000);
  await tick();
  expect(f.sample).toHaveBeenCalledTimes(samples);
  host.reply({ op: 'snapshot', ticket: 2, value: { kind: 'snapshot', seq: 1, data: 'final' } });
  await closing;
  expect(f.sessions.current(id)).toBeUndefined();
});

it.each(['write', 'resize'] as const)(
  'L20 §9.7: a refused %s cannot be acknowledged or replayed',
  async (op) => {
    const f = desktop();
    const host = f.connect(1, op);
    const {
      value: { id },
    } = await f.service.createTerminal(size, owner);
    const send = async () =>
      op === 'write'
        ? f.service.writeTerminal({ id, data: 'text' }, owner)
        : f.service.resizeTerminal({ id, cols: 90, rows: 29 }, owner);
    await expect(send()).rejects.toMatchObject({ code: 'terminal.exited' });
    expect(f.sessions.current(id)).toMatchObject(size);
    expect(host.seen).toEqual(['spawn', op]);
    const next = f.connect(2);
    await tick();
    expect(next.seen).toEqual([]);
  },
);
