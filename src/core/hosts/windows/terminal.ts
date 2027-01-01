import { PassThrough } from 'node:stream';
import { KodaError } from '../../kernel';
import type { HostFiles, HostIdentity, HostTerminal } from '../ports';
import { identityOf, Refused } from '../posix/start';
import { WINDOWS_COMMAND } from '../script';
import { typed, type WorkDeps } from './work';

/**
 * A program on the console of a connection (L24b §5.6, §5.30). A console is drawn again and again,
 * so no line of a script is sure to arrive in its output. The program is there when its file is.
 */

const TRIES = 300;
const EVERY_MS = 100;

export async function openWindowsTerminal(
  { link, clock, tier, files }: WorkDeps & { files: HostFiles },
  use: {
    /** The files of this terminal, without their ending. */
    base: string;
    request: object;
    pty: { cols: number; rows: number; term: string };
    signal?: AbortSignal;
  },
): Promise<HostTerminal> {
  const { base, request, pty, signal } = use;
  const stamp = `${base}.hb`;
  const text = typed(tier, request);
  await files.create(stamp, new Uint8Array(), 0o600);
  const exec = { class: 'long', pty, ...(signal ? { signal } : {}) } as const;
  const channel = await link.exec(WINDOWS_COMMAND, exec);
  channel.stdin.on('error', () => undefined);
  // Read from the start: a channel that nobody reads does not say that it ended.
  const stdout = new PassThrough({ highWaterMark: 1024 * 1024 });
  channel.stdout.pipe(stdout);
  channel.stderr.resume();
  let over = false;
  const end = () => (over = true);
  channel.exited.then(end, end);
  channel.stdin.write(text);

  async function started(): Promise<HostIdentity> {
    for (let n = 0; n < TRIES; n += 1) {
      const ended = over;
      const bytes = await files
        .read(`${base}.pid`, { offset: 0, length: 64 })
        .catch(() => undefined);
      const identity = bytes && identityOf(bytes.toString('latin1').trimEnd());
      if (identity) return identity;
      if (signal?.aborted) throw new KodaError('rpc.cancelled');
      // The supervisor says on the screen why, and there nobody reads it.
      if (ended) throw new Refused('program');
      await new Promise<void>((resolve) => clock.setTimer(EVERY_MS, resolve));
    }
    throw new KodaError('host.unreachable', { detail: 'no process of a terminal' });
  }
  const identity = await started().catch((error: unknown) => {
    channel.close();
    throw error;
  });

  /** The code of the channel went through the shell of the user (R5579), so a file has it too. */
  const exited = channel.exited.then(async (end) => {
    const said = await files
      .read(`${base}.status`, { offset: 0, length: 16 })
      .catch(() => undefined);
    const code = /^\d{1,10}$/.exec(said?.toString('latin1').trimEnd() ?? '')?.[0];
    return code === undefined ? end : { ...end, code: Number(code) };
  });
  exited.catch(() => undefined);

  let touched = 0;
  return {
    ...channel,
    stdout,
    exited,
    identity,
    close() {
      channel.close();
      // The supervisor ends the program when its file is gone. A hangup can be ignored.
      void files.remove(stamp).catch(() => undefined);
    },
    async touch() {
      // Only a change counts, whatever the two clocks say.
      touched = Math.max(touched + 1, Math.floor(clock.now() / 1_000));
      await files.touch(stamp, touched);
    },
  };
}
