import { once } from 'node:events';
import { PassThrough, type Readable } from 'node:stream';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { KodaError } from '../../kernel';
import type { HostDriver, HostEnd, HostFollow } from '../../hosts';
import { processGraceMs } from '../local/process';
import type { ProcessHandle, SpawnOpts } from '../ports';
import { around, record, unbegun, type Exit, type HostProcessEnv } from './process-env';

/**
 * A command that outlives its connection (L24b §4.2, §5.6). Its handle outlives it too: after a cut
 * it waits for the host, reads on from where it was, and only then says how the command ended.
 */

const OUTPUT_BUFFER = 1024 * 1024;
/** What nothing depends on yet is tried as often as a read (R4691). */
const TRIES = 4;

const linkLost = (error: unknown) => error instanceof KodaError && error.code === 'host.offline';

/** The end of a stop that was asked for, as a process of this computer reports it. */
function stopped(code: number | null): Exit {
  if (code === null || code === 137) return { exitCode: null, signal: 'SIGKILL' };
  return code === 143 ? { exitCode: null, signal: 'SIGTERM' } : { exitCode: code, signal: null };
}

/** A job that starts after its caller has left is ended, and nothing of it stays. */
async function startFor(
  driver: HostDriver,
  id: string,
  signal: AbortSignal,
  starting: Promise<HostFollow>,
): Promise<HostFollow> {
  let stop: () => void = () => undefined;
  const aborted = new Promise<never>((_, reject) => {
    stop = () => reject(new KodaError('rpc.cancelled'));
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
  });
  try {
    return await Promise.race([starting, aborted]);
  } catch (error) {
    void starting
      .then(async (follow) => {
        follow.stdout.resume();
        follow.stderr.resume();
        await driver.stop(follow.identity, 0);
        follow.leave();
        await driver.discard([id]);
      })
      .catch(() => undefined);
    throw error;
  } finally {
    signal.removeEventListener('abort', stop);
  }
}

/** Before the command is sent, a link that goes only costs time. */
async function prepared(env: HostProcessEnv, argv: readonly string[], opts: SpawnOpts) {
  for (let left = TRIES - 1; ; left -= 1) {
    const id = env.rows.newId();
    try {
      return { id, box: await around(env, id, argv, opts) };
    } catch (error) {
      if (!linkLost(error) || left === 0 || opts.signal.aborted) throw error;
      await yieldTurn();
    }
  }
}

export async function spawnDurable(
  env: HostProcessEnv,
  argv: readonly string[],
  opts: SpawnOpts,
): Promise<ProcessHandle> {
  const { signal } = opts;
  const { id, box } = await prepared(env, argv, opts);
  let { driver } = box;
  const row = record(env, id, argv, opts);
  const output = new PassThrough({ highWaterMark: OUTPUT_BUFFER });
  output.on('error', () => undefined);
  const read = { out: 0, err: 0 };
  /** The caller has its answer, and nobody looks after the job here any more. */
  const over = new AbortController();
  /** Who stops the job: the caller, or the Core after a cut. */
  let stopping: { grace: number; asked: boolean } | undefined;
  let ended = false;
  /** The link went before the first word of the command. */
  let unknown = false;

  async function take(stream: Readable, name: 'out' | 'err') {
    for await (const chunk of stream) {
      const bytes = chunk as Uint8Array;
      read[name] += bytes.length;
      if (name === 'err' && opts.stdoutOnly) opts.onStderr?.(bytes);
      else if (!output.writableEnded && !output.destroyed && !output.write(bytes))
        await Promise.race(
          ['drain', 'close'].map((event) => once(output, event, { signal: over.signal })),
        ).catch(() => undefined);
    }
  }

  /** What is left of a job after a cut. A call never goes on by itself, so nothing runs twice. */
  async function again(): Promise<HostFollow | undefined> {
    for (;;) {
      driver = await env.next(driver, over.signal);
      try {
        const [job] = await driver.inspect([id]);
        if (job?.state === 'alive' && job.identity && (stopping || !opts.background)) {
          stopping ??= { grace: processGraceMs(opts.owner), asked: false };
          await driver.stop(job.identity, stopping.grace);
        } else if (job?.state === 'alive') await box.again(driver);
        return await driver.follow(id, read);
      } catch (error) {
        if (!linkLost(error)) throw error;
      }
    }
  }

  /**
   * The first word of the command. When the link goes before it, only the host can tell whether the
   * command began (§4.2 `unknown`), so nobody else ends it and the next link is asked.
   */
  async function start(): Promise<HostFollow> {
    const leave = () => over.abort();
    env.rows.expected(id);
    try {
      const input = opts.stdin instanceof Uint8Array ? { input: opts.stdin } : {};
      return await startFor(driver, id, signal, driver.start(id, box.command, input));
    } catch (error) {
      if (!linkLost(error)) throw error;
      unknown = true;
      signal.addEventListener('abort', leave, { once: true });
      if (signal.aborted) leave();
      const job = await again();
      if (job) return job;
      throw new KodaError('tool.terminated');
    } finally {
      signal.removeEventListener('abort', leave);
    }
  }

  const first = await start().catch(async (error: unknown) => {
    // What may have run is in the log, and what surely did not is not.
    if (unknown) row.left();
    else env.rows.left(id);
    await unbegun({ after: box.after, driver }, id);
    throw error;
  });
  const { identity } = first;
  row.began(identity);

  /** Undefined when the host does not know the job any more. */
  async function settle(): Promise<HostEnd | undefined> {
    for (let now: HostFollow | undefined = first; now; now = await again()) {
      const streams = Promise.all([take(now.stdout, 'out'), take(now.stderr, 'err')]);
      const end = await now.ended.catch((error: unknown) => {
        if (linkLost(error)) return undefined;
        throw error;
      });
      // What came before the cut counts, so the next one reads on after it.
      await streams;
      if (end) return end;
    }
    return undefined;
  }

  /** What the command did is asked of the host, so a cut at this moment is waited for as well. */
  async function looked(code: number | null): Promise<void> {
    for (;;) {
      try {
        return await box.after(driver, code);
      } catch (error) {
        if (!linkLost(error)) throw error;
        driver = await env.next(driver, over.signal);
      }
    }
  }

  async function collect(): Promise<Exit> {
    const end = await settle();
    ended = true;
    const code = end?.code ?? null;
    try {
      await looked(code);
    } finally {
      row.ended(code);
      // The files were only there for the case that this answer never came.
      await driver.discard([id]).catch(() => undefined);
    }
    if (end?.full) throw new KodaError('host.disk_full');
    if (stopping?.asked) return stopped(code);
    // Nobody here asked for this end.
    if (stopping || code === null) throw new KodaError('tool.terminated');
    return { exitCode: code, signal: null };
  }

  let answer: (exit: Exit) => void = () => undefined;
  const answered = new Promise<Exit>((resolve) => (answer = resolve));

  function kill(grace: number) {
    if (ended || (stopping?.asked && grace >= stopping.grace)) return;
    stopping = { grace, asked: true };
    driver.stop(identity, grace).catch(() => {
      if (ended) return;
      // The caller does not wait for a host that is away.
      row.left();
      answer(stopped(null));
      over.abort();
    });
  }
  const terminate = () => kill(processGraceMs(opts.owner));
  const cancel = opts.timeoutMs > 0 ? env.clock.setTimer(opts.timeoutMs, terminate) : undefined;
  if (signal.aborted) terminate();
  else signal.addEventListener('abort', terminate, { once: true });

  const collected = collect().catch((error: unknown) => {
    // Nobody will reach this host again, so nobody can say what became of the job.
    if (!ended && !over.signal.aborted) row.left();
    throw error;
  });
  const exited = Promise.race([collected, answered]).finally(async () => {
    // Without an answer of the host, this computer puts away what it has of the command.
    await box.after(null, null).catch(() => undefined);
    cancel?.();
    signal.removeEventListener('abort', terminate);
    output.end();
  });
  collected.catch(() => undefined);
  exited.catch(() => undefined);
  return {
    pid: identity.pgid,
    pgid: identity.pgid,
    output,
    write: () => undefined,
    endInput: () => undefined,
    kill: (name) => kill(name === 'SIGTERM' ? processGraceMs(opts.owner) : 0),
    exited,
    egress: box.egress,
  };
}
