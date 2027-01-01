import type { ProcessHandle, SpawnOpts } from '../ports';
import { spawnDurable } from './durable';
import { ending, merged, spawnPipes, spawnTerminal } from './live';
import { commandOf, type HostProcessEnv } from './process-env';

/**
 * A question of Koda itself, such as the state of a checkout. It ends with its channel, leaves no
 * file on the host and has no row: after a cut it is simply asked again.
 */
async function spawnPlain(
  env: HostProcessEnv,
  argv: readonly string[],
  opts: SpawnOpts,
): Promise<ProcessHandle> {
  const command = await commandOf(env, argv, opts);
  const driver = await env.driver(opts.signal);
  const began = env.clock.now();
  const channel = await driver.run(command, {
    class: 'short',
    signal: opts.signal,
    ...(opts.forwardAgent ? { forwardAgent: true } : {}),
    ...(opts.stdin instanceof Uint8Array ? { input: opts.stdin } : {}),
  });
  let output = channel.stdout;
  if (opts.stdoutOnly) {
    if (opts.onStderr) channel.stderr.on('data', opts.onStderr);
    channel.stderr.resume();
  } else output = merged([channel.stdout, channel.stderr]);
  let killed = false;
  const kill = () => {
    killed = true;
    channel.close();
  };
  const release = ending(env, opts, kill);
  const exited = channel.exited
    .then(({ code, signal }) => {
      const exitCode = killed || signal ? null : code;
      const { runId = null, cwd } = opts;
      env.audit?.({ runId, argv, cwd, exitCode, durationMs: env.clock.now() - began });
      return { exitCode, signal: killed ? 'SIGKILL' : signal };
    })
    .finally(release);
  exited.catch(() => undefined);
  return {
    // It is known by its channel alone.
    pid: 0,
    pgid: null,
    output,
    write: () => undefined,
    endInput: () => undefined,
    kill,
    exited,
    egress: null,
  };
}

/** `exec` and `spawn` on a host (L24b §5.5, §5.6). The options tell which way is right. */
export function spawnOnHost(
  env: HostProcessEnv,
  argv: readonly string[],
  opts: SpawnOpts,
): Promise<ProcessHandle> {
  if (opts.pty) return spawnTerminal(env, argv, { ...opts, pty: opts.pty });
  if (opts.streaming || opts.stdin === 'pipe') return spawnPipes(env, argv, opts);
  const { owner = 'tool', runId } = opts;
  // The end of a tool's command has to be found out after a cut: it may have changed something. A
  // confined one leaves files that somebody has to take away.
  return owner === 'tool' || runId || opts.sandboxed
    ? spawnDurable(env, argv, opts)
    : spawnPlain(env, argv, opts);
}
