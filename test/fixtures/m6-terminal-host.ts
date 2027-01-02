import { vi } from 'vitest';
import type { WorkingCopy } from '../../src/core/code';
import { Readable } from 'node:stream';
import type { Workspace, ProcessHandle } from '../../src/core/workspace';
import type { TerminalHosts } from '../../src/core/terminals/ports';
import { paired, size } from './m6-terminal-remote';
import { owner } from './m6-terminal-session';

function exactTarget(args: readonly string[]) {
  const [, flag, target] = args;
  if (flag !== '-t' || !target?.startsWith('=') || args.length !== 3)
    throw new Error('Expected an exact target');
  return target.slice(1);
}
function status(exitCode: number): ProcessHandle {
  return {
    pid: 2,
    pgid: 2,
    output: Readable.from([]),
    write: vi.fn(),
    endInput: vi.fn(),
    kill: vi.fn(),
    exited: Promise.resolve({ exitCode, signal: null }),
  };
}

export function hostFixture<T extends Parameters<typeof paired>[0]>(
  t: T,
  worktreeId: string,
  capability: boolean | 'unbound' = true,
) {
  const hostId = t.ids.next('hst');
  const root = '/remote/work';
  const repoId = String(
    t.db.conn.prepare('select repo_id from worktrees where id=?').pluck().get(worktreeId),
  );
  const tree: WorkingCopy = {
    ...{ hostId, repoId, worktreeId, root, mainRoot: root },
    ...{ git: true, format: 'sha256' },
  };
  let link = new AbortController();
  let tmux = capability === true;
  let recover: ((id: string) => Promise<void>) | undefined;
  const hosts: TerminalHosts = {
    connection: (id) =>
      id === hostId && !link.signal.aborted ? { tmux, signal: link.signal } : undefined,
    onConnected(fn) {
      recover = fn;
      return () => {
        recover = undefined;
      };
    },
  };
  const server = new Set<string>();
  function create(args: readonly string[]) {
    const [, detached, flag, name] = args;
    if (detached !== '-d' || flag !== '-s' || !name)
      throw new Error('Expected a named detached session');
    if (server.has(name)) return status(1);
    server.add(name);
    return status(0);
  }
  const exec = vi.fn<Workspace['exec']>(async (program, args, opts) => {
    opts.signal.throwIfAborted();
    if (program !== 'tmux') throw new Error('Unexpected host program');
    const [op] = args;
    if (op === 'new-session') return create(args);
    const name = exactTarget(args);
    if (op === 'has-session') return status(server.has(name) ? 0 : 1);
    if (op === 'kill-session') return status(server.delete(name) ? 0 : 1);
    throw new Error('Unexpected tmux operation');
  });
  const target = vi.fn((id: string) => id);
  const f = paired(t, {
    ...(capability === 'unbound' ? {} : { hosts }),
    projects: () => ({ resolve: () => tree, primary: () => tree }),
    exec,
    target,
  });
  const notify = async (id: string = hostId) => recover?.(id);
  function replace(available = tmux) {
    tmux = available;
    link = new AbortController();
    return notify();
  }
  const start = async () =>
    (await f.service.createTerminal({ ...size, worktreeId }, owner)).value.id;
  return {
    ...f,
    target,
    link: () => link,
    start,
    tree,
    exec,
    hostId,
    server,
    notify,
    replace,
    command: (name: string) => exec.mock.calls.filter(([, args]) => args[0] === name),
  };
}
