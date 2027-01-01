import type { Readable, Writable } from 'node:stream';
import { finished } from 'node:stream/promises';
import { KodaError } from '../../kernel';

/** A child of this Core, as `core/processes` starts it. */
export interface DeskChild {
  readonly stdin: Writable | null;
  readonly stdout: Readable | null;
  readonly stderr: Readable | null;
  readonly exited: Promise<{ exitCode: number | null }>;
  stop(): Promise<unknown>;
}
export type StartChild = (command: string, args: readonly string[]) => Promise<DeskChild>;

/** The way to `koda-desk`, as `core/computer` uses it. */
export interface DeskStreams {
  readonly stdin: Writable;
  readonly stdout: Readable;
  close(): void;
}

const ANSWER_MAX = 4_096;

/** Any text inside a file of XML. */
export const xml = (text: string): string =>
  text.replace(/[&<>"']/g, (one) => `&#${one.charCodeAt(0).toString()};`);

/** What it says beside its output is read, so that it does not wait, and kept nowhere. */
const quiet = (child: DeskChild) => child.stderr?.on('error', () => undefined).resume();
const end = (child: DeskChild) => void child.stop().catch(() => undefined);

/** A child that serves until somebody closes it. */
export async function streamsOf(child: DeskChild): Promise<DeskStreams> {
  const { stdin, stdout } = child;
  if (!stdin || !stdout) {
    await child.stop();
    throw new KodaError('computer.driver_failed');
  }
  quiet(child);
  return { stdin, stdout, close: () => end(child) };
}

/** A program that answers and ends. Null: it did not start, or it hangs. */
export async function answerOf(
  start: StartChild,
  command: string,
  args: readonly string[],
  signal: AbortSignal,
): Promise<{ code: number | null; words: string } | null> {
  const child = await start(command, args).catch(() => null);
  if (!child) return null;
  quiet(child);
  child.stdin?.on('error', () => undefined).end();
  let words = '';
  child.stdout
    ?.on('error', () => undefined)
    .on('data', (data: Buffer) => {
      if (words.length < ANSWER_MAX) words += data.toString();
    });
  const late = new Promise<null>((resolve) => {
    signal.addEventListener('abort', () => resolve(null), { once: true });
    if (signal.aborted) resolve(null);
  });
  // Its last words can come after its end.
  const said = child.stdout ? finished(child.stdout).catch(() => undefined) : undefined;
  const over = child.exited.catch(() => null).then(async (how) => (await said, how));
  const ended = await Promise.race([over, late]);
  if (ended === null) {
    end(child);
    return null;
  }
  return { code: ended.exitCode, words: words.slice(0, ANSWER_MAX) };
}
