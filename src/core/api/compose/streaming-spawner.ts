import type { Readable } from 'node:stream';
import { KodaError } from '../../kernel';
import type { ProcessSpawner } from '../../processes';
import {
  KILL_GRACE_MS,
  processGraceMs,
  type StreamingProcess,
  type StreamingSpawner,
} from '../../workspace';

/**
 * P's `ProcessSpawner` as T's workspace consumes it (L08 §5.7, M3 integration): one output stream
 * (stdout then stderr chunks in arrival order), `write`/`endInput` over the child's stdin, the
 * process group of the leader (POSIX: `pgid = pid`; Windows: none). A sandboxed request keeps its
 * `profile`, so confinement stays P's (`{ sandboxed: true, profile }`, never `Sandbox.wrap`).
 * Only the terminal workspace receives its own PTY route. Never downgrade a confined request.
 *
 * `kill('SIGTERM')` is P's group stop (L06 AC 9, L08 AC 11): SIGTERM to the whole group now and
 * SIGKILL to any member still alive after the grace, whether or not the leader is still there. The
 * workspace's own SIGKILL follow-up is skipped once the leader has exited, so without this a
 * grandchild that ignores SIGTERM and left the pipes would outlive its command.
 */
/** SIGTERM → SIGKILL grace of a group stop (L06 AC 9: within 3 s). */
export const TERM_GRACE_MS = KILL_GRACE_MS;

export function streamingSpawnerOf(
  spawner: ProcessSpawner,
  platform: NodeJS.Platform,
  pty?: StreamingSpawner,
): StreamingSpawner {
  return {
    async spawn(request) {
      if (request.pty) {
        if (pty && request.owner === 'terminal' && !request.sandboxed && !request.profile)
          return pty.spawn(request);
        throw new KodaError('tool.invalid_input', { detail: 'pty is not available' });
      }
      const { pty: _pty, stdin, ...rest } = request;
      const child = await spawner.spawn({ ...rest, stdin: stdin === 'pipe' ? 'pipe' : 'ignore' });
      const proc: StreamingProcess = {
        processId: child.processId,
        pid: child.pid,
        pgid: platform === 'win32' ? null : child.pid,
        kill(signal) {
          if (signal === 'SIGKILL') child.kill('SIGKILL');
          else void child.stop(processGraceMs(request.owner));
        },
        exited: child.exited,
        stdin: child.stdin,
        stdout: child.stdout,
        stderr: child.stderr,
        stop: (graceMs) => child.stop(graceMs),
        output: merged([child.stdout, child.stderr]),
        write(data) {
          child.stdin?.write(data);
        },
        endInput() {
          child.stdin?.end();
        },
      };
      return proc;
    },
  };
}

/** The chunks of every stream as they arrive; ends when all of them ended. */
async function* merged(streams: readonly (Readable | null)[]): AsyncGenerator<Uint8Array> {
  const queue: Uint8Array[] = [];
  let open = 0;
  let wake: (() => void) | null = null;
  const notify = () => {
    const w = wake;
    wake = null;
    w?.();
  };
  for (const stream of streams) {
    // The iterator starts lazily. A stopped child may have closed a pipe before the first read.
    if (!stream || stream.readableEnded || (stream.closed && !stream.readableLength)) continue;
    open += 1;
    stream.on('data', (chunk: Buffer | string) => {
      queue.push(
        typeof chunk === 'string' ? new TextEncoder().encode(chunk) : new Uint8Array(chunk),
      );
      notify();
    });
    let ended = false;
    const done = () => {
      if (ended) return;
      ended = true;
      open -= 1;
      notify();
    };
    stream.once('end', done);
    stream.once('close', done);
    stream.once('error', done);
  }
  for (;;) {
    const chunk = queue.shift();
    if (chunk) {
      yield chunk;
      continue;
    }
    if (open <= 0) return;
    await new Promise<void>((resolve) => (wake = resolve));
  }
}
