import type { StreamingProcess, StreamingSpawner } from './ports';
import type { FakeChild } from './contract';

/**
 * Test-only stand-in for P's spawner (no `child_process` outside `core/processes`, M3 breakdown
 * §4.1 rule 1): each spawn runs a script that writes output chunks, reads stdin and exits when
 * told. Records every request and every signal sent.
 */

export type { FakeChild, FakeSpawnRequest } from './contract';

export type FakeScript = (child: FakeChild) => void;

export function fakeSpawner(script: FakeScript = (c) => c.exit(0)) {
  const children: FakeChild[] = [];
  let nextPid = 4000;
  const spawner: StreamingSpawner = {
    spawn(request) {
      const queue: Uint8Array[] = [];
      let wake: (() => void) | null = null;
      let ended = false;
      let resolveExit!: (r: { exitCode: number | null; signal: string | null }) => void;
      const exited = new Promise<{ exitCode: number | null; signal: string | null }>((r) => {
        resolveExit = r;
      });
      const pid = (nextPid += 1);
      const child: FakeChild = {
        request,
        pid,
        signals: [],
        stdin: [],
        stdinEnded: false,
        emit(text) {
          if (ended) return;
          queue.push(typeof text === 'string' ? new TextEncoder().encode(text) : text);
          wake?.();
        },
        exit(code, signal = null) {
          if (ended) return;
          ended = true;
          wake?.();
          resolveExit({ exitCode: code, signal });
        },
      };
      children.push(child);
      async function* output(): AsyncGenerator<Uint8Array> {
        for (;;) {
          const chunk = queue.shift();
          if (chunk) {
            yield chunk;
            continue;
          }
          if (ended) return;
          await new Promise<void>((r) => (wake = r));
          wake = null;
        }
      }
      const proc: StreamingProcess = {
        processId: `prc_fake${pid}`,
        pid,
        pgid: pid,
        stdin: null,
        stdout: null,
        stderr: null,
        stop() {
          child.signals.push('SIGTERM');
          child.exit(null, 'SIGTERM');
          return Promise.resolve({ escalated: false });
        },
        output: output(),
        exited,
        kill(signal = 'SIGTERM') {
          child.signals.push(signal);
          if (signal === 'SIGKILL') child.exit(null, 'SIGKILL');
        },
        write(data) {
          child.stdin.push(data);
        },
        endInput() {
          child.stdinEnded = true;
        },
      };
      queueMicrotask(() => script(child));
      return Promise.resolve(proc);
    },
  };
  return { spawner, children };
}
