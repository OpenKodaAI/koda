import { mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { onTestFinished, vi } from 'vitest';
import { tempDir } from '../../kernel/testing';
import {
  createTerminals,
  type SignInForwardRequest,
  type TerminalDeps,
  type TerminalHosts,
} from '../../terminals';
import { createLocalWorkspace, type OwnedListener, type Workspace } from '../../workspace';
import { caller, fixture } from './fixture';
import { createRuntimeInstalls, type InstallDeps, type Machine } from './index';

export function bind(request: SignInForwardRequest) {
  return {
    request,
    bound: true,
    localAddress: '127.0.0.1',
    localPort: request.port,
    close: vi.fn(),
  } as const;
}

type TestContext = Parameters<typeof fixture>[0] &
  Pick<TerminalDeps, 'bus'> & {
    clock: { advance(ms: number): void };
    close(): void;
  };
export async function hostLogin(t: TestContext, kind: 'codex' | 'claude-cli' = 'codex') {
  const dir = tempDir();
  const { deps, secrets } = await fixture(t, dir, vi.fn());
  const hostId = t.ids.next('hst');
  const home = '/home/test';
  const root = home + '/.koda/n/' + t.ids.ulid();
  const mirror = (path: string) => join(dir.path, 'host', path);
  const mkdir = vi.fn((path: string, mode: number) => {
    mkdirSync(mirror(path), { recursive: true, mode });
  });
  const read = vi.fn<Workspace['read']>();
  const readFile = vi.fn<Workspace['readFile']>();
  let latest: ReturnType<typeof bind> | undefined;
  const forward = vi.fn<NonNullable<Machine['forward']>>(async (request) => {
    latest = bind(request);
    return latest;
  });
  function lastLease() {
    if (!latest) throw new Error('Expected the fixture to bind a forward');
    return latest;
  }
  const probe = vi.fn<Machine['probe']>(async () => ({ signedIn: true, models: 0, listing: [] }));
  const scratch = vi.fn((id: string) => ({ dir: root + '/run/' + id, close: vi.fn() }));
  const machine: Machine = {
    platform: 'linux',
    env: { HOME: home },
    shell: '/bin/sh',
    executable: (command) => ({ path: '/bin/' + command, stamp: 'remote' }),
    directory(id, _runtime, create) {
      const path = root + '/cli/' + id;
      if (create) mkdir(path, 0o700);
      return path;
    },
    remove: vi.fn(),
    scratch,
    forward,
    probe,
    run: async () => ({ stdout: kind === 'codex' ? '0.178.0' : '2.1.351', code: 0 }),
  };
  const output = new PassThrough();
  let exit!: (exitCode: number) => void;
  const exited = new Promise<{ exitCode: number; signal: null }>((resolve) => {
    exit = (exitCode) => resolve({ exitCode, signal: null });
  });
  function finish(code: number) {
    exit(code);
    output.end();
  }
  const write = vi.fn();
  const proc = {
    pid: 313,
    pgid: 313,
    output,
    write,
    endInput: vi.fn(),
    kill: vi.fn(() => finish(9)),
    exited,
    pty: { resize: vi.fn(), pause: vi.fn(), resume: vi.fn(), snapshot: vi.fn() },
  };
  const spawn = vi.fn<Workspace['spawn']>(async () => proc);
  const exec = vi.fn<Workspace['exec']>();
  const observations: OwnedListener[] = [];
  const sample = vi.fn<Workspace['listListeningPorts']>(async (_pids, observe) => {
    for (const item of observations) observe?.(item);
    return observations.map(({ port }) => port);
  });
  function listener(port = 1455, address = '127.0.0.1', pid = proc.pid) {
    return {
      pid,
      port,
      label: 'private-test-label',
      binding: { rootPid: proc.pid, pgid: proc.pgid, hostId, address },
    };
  }
  const local = createLocalWorkspace({
    clock: t.clock,
    token: t.ids.ulid,
    platform: 'linux',
    guard: () => 'outside_scope',
    trashDir: dir.path,
    sandbox: 'unsandboxed',
  });
  const ws: Workspace = {
    ...local,
    capabilities: { ...local.capabilities, listeningPorts: true },
    target: { kind: 'host', hostId },
    spawn,
    exec,
    read,
    readFile,
    realpath: async (path) => path,
    listListeningPorts: sample,
  };
  let link = new AbortController();
  let replace: Parameters<TerminalHosts['onConnected']>[0] | undefined;
  const hosts: TerminalHosts = {
    connection: vi.fn((id) => (id === hostId ? { tmux: true, signal: link.signal } : undefined)),
    onConnected(listener) {
      replace = listener;
      return () => {
        replace = undefined;
      };
    },
  };
  const put = vi.fn(async () => {
    throw new Error('Unexpected screen persistence');
  });
  const sessions = createTerminals({
    ...t,
    env: {},
    home: dir.path,
    hosts,
    workspace: (id) =>
      id ? ws : { ...local, listListeningPorts: vi.fn(), listeningSockets: vi.fn() },
    settings: deps.settings,
    domainBus: deps.bus,
    redactor: deps.redactor,
    projects: vi.fn(),
    pty: { spawn: vi.fn(), close: vi.fn() },
    blobs: { put, removeRef: vi.fn(), resolve: () => undefined, verify: async () => 'missing' },
  });
  const notice = vi.fn<NonNullable<InstallDeps['signInNotice']>>();
  const cleared = vi.fn<NonNullable<InstallDeps['signInNoticeCleared']>>();
  const changed = vi.fn();
  deps.bus.on('ports.changed', changed);
  deps.terminals = sessions;
  deps.signInNotice = notice;
  deps.signInNoticeCleared = cleared;
  deps.remote = (id) => {
    if (id !== hostId) throw new Error('Wrong host');
    return machine;
  };
  const installs = createRuntimeInstalls(deps);
  onTestFinished(async () => {
    installs.close();
    await sessions.close();
    secrets.close();
    dir.cleanup();
    t.close();
  });
  const service = installs.service;
  await service.detect({ kind, hostId }, caller);
  await service.setFlag({ kind, enabled: true, disclosureVersion: 1 }, caller);
  const {
    value: { credentialId },
  } = await service.addLogin({ runtime: kind, isolated: true, hostId }, caller);
  const start = async () => (await service.signIn({ credentialId }, caller)).value.terminalId;
  async function tick(ms = 1000) {
    t.clock.advance(ms);
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  return {
    hostId,
    credentialId,
    root,
    machine,
    mkdir,
    read,
    readFile,
    forward,
    probe,
    scratch,
    proc,
    ws,
    hosts,
    sessions,
    installs,
    deps,
    changed,
    put,
    notice,
    cleared,
    start,
    tick,
    exit,
    finish,
    write,
    spawn,
    exec,
    observations,
    sample,
    listener,
    lastLease,
    mode: (path: string) => statSync(mirror(path)).mode & 0o777,
    link: () => link,
    async replace() {
      link = new AbortController();
      await replace?.(hostId);
    },
  };
}
