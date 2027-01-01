import { mkdirSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import type { StreamingProcess, StreamingSpawner, Workspace } from '../../workspace';
import { createLocalWorkspace, isWithin, rootsGuard } from '../../workspace';
import type { ToolScope, ToolScopes } from '../ports';
import type { TestDb } from './run';

/** Test-only: a scripted streaming spawner (P) and the scopes fake over a real LocalWorkspace. */

export interface ScriptedChild {
  request: Parameters<StreamingSpawner['spawn']>[0];
  pid: number;
  signals: string[];
  stdin: string[];
  /** What the egress proxy saw for this command (P2); a script sets it before `exit`. */
  egress: { connected: boolean; blocked: string[] };
  emit(text: string): void;
  exit(code: number | null, signal?: string | null): void;
}

/** P: a scripted spawner (no `child_process` in Core tests, M3 breakdown §4.1 rule 1). */
export function scriptedSpawner(script: (child: ScriptedChild) => void = (c) => c.exit(0)) {
  const children: ScriptedChild[] = [];
  let consumed!: () => void;
  let signalled!: () => void;
  const firstOutput = new Promise<void>((resolve) => {
    consumed = resolve;
  });
  const firstSignal = new Promise<void>((resolve) => {
    signalled = resolve;
  });
  let pid = 7000;
  const spawner: StreamingSpawner = {
    spawn(request) {
      const queue: Uint8Array[] = [];
      let wake: (() => void) | null = null;
      let ended = false;
      let done: (r: { exitCode: number | null; signal: string | null }) => void = () => undefined;
      const exited = new Promise<{ exitCode: number | null; signal: string | null }>((r) => {
        done = r;
      });
      const child: ScriptedChild = {
        request,
        pid: (pid += 1),
        signals: [],
        stdin: [],
        egress: { connected: false, blocked: [] },
        emit(text) {
          if (ended) return;
          queue.push(new TextEncoder().encode(text));
          wake?.();
        },
        exit(code, signal = null) {
          if (ended) return;
          ended = true;
          wake?.();
          done({ exitCode: code, signal });
        },
      };
      children.push(child);
      async function* output(): AsyncGenerator<Uint8Array> {
        for (;;) {
          const chunk = queue.shift();
          if (chunk) {
            yield chunk;
            // The consumer has recorded the chunk before a test advances its virtual clock.
            consumed();
          } else if (ended) return;
          else await new Promise<void>((r) => (wake = r));
        }
      }
      const proc: StreamingProcess = {
        processId: `prc_fake${child.pid}`,
        pid: child.pid,
        pgid: child.pid,
        stdin: null,
        stdout: null,
        stderr: null,
        stop() {
          child.signals.push('SIGTERM');
          signalled();
          child.exit(null, 'SIGTERM');
          return Promise.resolve({ escalated: false });
        },
        output: output(),
        exited,
        kill(signal = 'SIGTERM') {
          child.signals.push(signal);
          signalled();
          if (signal === 'SIGKILL') child.exit(null, 'SIGKILL');
        },
        write: (data) => child.stdin.push(new TextDecoder().decode(data)),
        endInput: () => undefined,
        egress: {
          connected: () => child.egress.connected,
          blockedHosts: () => child.egress.blocked,
        },
      };
      queueMicrotask(() => script(child));
      return Promise.resolve(proc);
    },
  };
  return { spawner, children, firstOutput, firstSignal };
}

/** A scope rooted at `<dir>/work` on a real `LocalWorkspace` (writes inside the root only). */
export function fakeScopes(t: TestDb, spawner: StreamingSpawner) {
  const root = join(t.dir, 'work');
  const tempDir = join(t.dir, 'run-tmp');
  const denied = join(t.dir, 'home', '.ssh');
  const aws = join(t.dir, 'home', '.aws');
  const dataDir = join(t.dir, 'data');
  for (const d of [root, tempDir, denied, aws, dataDir]) mkdirSync(d, { recursive: true });
  let n = 0;
  const workspace: Workspace = createLocalWorkspace({
    guard: rootsGuard({ readRoots: [t.dir], writeRoots: [root], denylist: [denied, aws, dataDir] }),
    clock: t.clock,
    token: () => (n += 1).toString(16).padStart(8, '0'),
    trashDir: join(t.dir, 'trash'),
    sandbox: 'active',
    spawner,
  });
  const scope: ToolScope = {
    workingRoot: root,
    tempDir,
    hostId: null,
    workspace,
    async resolvePath(path) {
      const real = await workspace.realpath(isAbsolute(path) ? path : join(root, path));
      return { real, inRoots: isWithin(real, root) };
    },
  };
  const scopes: ToolScopes = { forRun: () => Promise.resolve(scope) };
  return { scopes, scope, root, denied, aws, dataDir };
}
