import { KodaError, type Clock } from '../../kernel';
import type { ProcessHandle, SpawnOpts, StreamingSpawner } from '../ports';

/**
 * `exec` and `spawn` of `LocalWorkspace` (L08 §5.7): no shell of their own (the shell tool passes
 * `[shell, '-c', command]`), every child through P's spawner in its own process group, abort and
 * timeout kill the group: SIGTERM, then SIGKILL after the grace (L08 §5.6). The egress the
 * sandboxed spawner reports for the command is passed through (P2).
 */

/** L08 §5.6: SIGKILL 3 s after SIGTERM (P's spawner also escalates; this is the backstop). */
export const KILL_GRACE_MS = 3_000;

export function processGraceMs(owner: SpawnOpts['owner']) {
  return owner === 'runtime' ? 5_000 : KILL_GRACE_MS;
}

export async function spawnLocal(
  spawner: StreamingSpawner,
  clock: Clock,
  argv: readonly string[],
  opts: SpawnOpts,
): Promise<ProcessHandle> {
  const [command, ...args] = argv;
  if (command === undefined) throw new TypeError('empty argv');
  const proc = await spawner.spawn({
    owner: opts.owner ?? 'tool',
    runId: opts.runId ?? null,
    stepId: opts.stepId ?? null,
    command,
    args,
    cwd: opts.cwd,
    env: opts.env,
    ...(opts.runtimeEnvKeys ? { runtimeEnvKeys: opts.runtimeEnvKeys } : {}),
    ...(opts.shellEnvKeys ? { shellEnvKeys: opts.shellEnvKeys } : {}),
    sandboxed: opts.sandboxed ?? false,
    stdin: opts.stdin === undefined ? 'null' : 'pipe',
    ...(opts.pty
      ? { pty: opts.owner === 'terminal' ? { ...opts.pty, signal: opts.signal } : opts.pty }
      : {}),
  });
  let output = proc.output;
  if (opts.stdoutOnly) {
    // The default merged iterator is lazy. Drain diagnostics independently so the child
    // cannot block behind a full stderr pipe or inject bytes into a binary frame.
    const { onStderr } = opts;
    if (onStderr) proc.stderr?.on('data', onStderr);
    proc.stderr?.on('error', () => undefined).resume();
    if (!proc.stdout) {
      proc.kill('SIGKILL');
      await proc.exited;
      throw new KodaError('tool.unavailable', { detail: 'separate stdout required' });
    }
    output = proc.stdout;
  }
  if (opts.stdin instanceof Uint8Array) {
    proc.write(opts.stdin);
    proc.endInput();
  }
  let exited = false;
  let terminating = false;
  const cancels: (() => void)[] = [];
  const terminate = () => {
    if (exited || terminating) return;
    terminating = true;
    proc.kill('SIGTERM');
    cancels.push(clock.setTimer(processGraceMs(opts.owner), () => exited || proc.kill('SIGKILL')));
  };
  // A CLI that closed its input cannot answer the next request (R4048). Its exit settles the turn.
  if (opts.stdin === 'pipe') proc.stdin?.once('error', terminate);
  if (opts.signal.aborted) terminate();
  else opts.signal.addEventListener('abort', terminate, { once: true });
  if (opts.timeoutMs > 0) cancels.push(clock.setTimer(opts.timeoutMs, terminate));
  const done = proc.exited.finally(() => {
    exited = true;
    for (const cancel of cancels) cancel();
    opts.signal.removeEventListener('abort', terminate);
  });
  return {
    pid: proc.pid,
    ...(proc.pty ? { pty: proc.pty } : {}),
    pgid: proc.pgid,
    output,
    write: (data) => proc.write(data),
    endInput: () => proc.endInput(),
    kill: (signal) => proc.kill(signal ?? 'SIGKILL'),
    exited: done,
    egress: proc.egress ?? null,
  };
}
