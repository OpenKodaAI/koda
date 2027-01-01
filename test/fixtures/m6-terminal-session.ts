import { onTestFinished, vi } from 'vitest';
import { createDomainBus } from '../../src/core/kernel';
import {
  createLocalWorkspace,
  type ProcessHandle,
  type SpawnOpts,
  type Workspace,
} from '../../src/core/workspace';
import { createRedactor } from '../../src/core/secrets';
import { createTerminals, type TerminalDeps, type TerminalRemote } from '../../src/core/terminals';
import { PassThrough } from 'node:stream';

export const owner = { principal: 'local-desktop', clientId: 'local' } as const;
type FixtureKernel = Pick<TerminalDeps, 'ids' | 'clock' | 'db' | 'bus' | 'feed'> & {
  dir: string;
  close(): void;
};
export function sessionFixture<T extends FixtureKernel>(
  t: T,
  testEcho = false,
  remote?: TerminalRemote,
  host?: Pick<TerminalDeps, 'hosts' | 'projects'> & {
    exec: Workspace['exec'];
    target?(id: string): string;
  },
) {
  const redactor = createRedactor();
  const write = vi.fn(),
    pause = vi.fn(),
    resume = vi.fn(),
    resize = vi.fn(),
    snapshot = vi.fn(async () => ({ seq: 1, data: 'screen' })),
    put = vi.fn(async () => {
      throw new Error('offline');
    });
  const spawn = vi.fn(
    async (_argv: readonly string[], _opts: SpawnOpts): Promise<ProcessHandle> => {
      const output = new PassThrough();
      let finish: (code: number) => void = () => {};
      const exited = new Promise<{ exitCode: number; signal: null }>((resolve) => {
        finish = (exitCode) => {
          output.end();
          resolve({ exitCode, signal: null });
        };
      });
      children.push({ output, finish });
      return {
        pid: 1,
        pgid: 1,
        output,
        exited,
        write,
        endInput: vi.fn(),
        kill: () => finish(9),
        pty: { pause, resume, resize, snapshot },
      };
    },
  );
  const children: { output: PassThrough; finish(code: number): void }[] = [];
  const realpath = vi.fn(async (p: string) => p);
  const workspace = createLocalWorkspace({
    clock: t.clock,
    token: t.ids.ulid,
    guard: () => 'ok',
    sandbox: 'unsandboxed',
    trashDir: t.dir,
    platform: 'linux',
  });
  const deps: TerminalDeps = {
    ...(remote ? { remote } : {}),
    ...(host?.hosts ? { hosts: host.hosts } : {}),
    ...t,
    settings: { get: () => 1000 },
    domainBus: createDomainBus(),
    env: { HOME: t.dir, SHELL: '/bin/sh', UNLISTED: 'fixture' },
    home: '/fixture',
    testEcho,
    blobs: { put, removeRef: vi.fn(), resolve: () => undefined, verify: async () => 'missing' },
    redactor,
    workspace: (hostId) => ({
      ...workspace,
      target: hostId
        ? { kind: 'host', hostId: host?.target?.(hostId) ?? hostId }
        : { kind: 'local' },
      exec: host?.exec ?? vi.fn(),
      spawn,
      realpath,
      lstat: async () => ({ kind: 'dir', size: 0, dev: 0, ino: 0, mtimeMs: 0, mode: 0, nlink: 1 }),
      listListeningPorts: async () => [],
    }),
    projects:
      host?.projects ??
      (() => {
        throw new Error();
      }),
    pty: { spawn: vi.fn(), close: vi.fn() },
  };
  let sessions = createTerminals(deps);
  onTestFinished(async () => {
    await sessions.close();
    t.close();
  });
  return {
    ...t,
    domainBus: deps.domainBus,
    redactor,
    sessions,
    realpath,
    service: sessions.service,
    async reopen() {
      await sessions.close();
      sessions = createTerminals(deps);
      return sessions;
    },
    children,
    spawn,
    put,
    write,
    pause,
    resume,
    snapshot,
    resize,
  };
}
