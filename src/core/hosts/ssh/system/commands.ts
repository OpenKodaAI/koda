import type { Readable } from 'node:stream';
import { PassThrough, Writable } from 'node:stream';
import { KodaError } from '../../../kernel';
import type { ExecOptions, HostChannel } from '../../ports';
import { NO_RULES } from '../../terminal-rules';
import type { Folder } from './folder';
import type { Master } from './master';
import { FIXED } from './options';
import { spawnTool, withoutAsking, type LocalTerminal, type SystemClient } from './tools';

/** The commands of Koda over the connection of the user's `ssh` (L24b §5.2, §5.5). */

export const offline = () => new KodaError('host.offline');
/** In the words of the library, so that the pool treats both clients alike. */
const full = () => new Error('(SSH) Channel open failure: refused');

/**
 * No file of the user is read for them: the connection has what the file says. Without its socket
 * `ssh` would make another connection by itself, so there is no way for that one.
 */
export const joining = (folder: Folder, log: string, more: readonly string[] = []): string[] => [
  ...['-F', 'none', '-S', folder.control, '-v', '-E', log, '-e', 'none'],
  ...more,
  ...FIXED,
  ...['BatchMode=yes', 'ProxyCommand=/bin/false', 'ConnectTimeout=1'].flatMap((o) => ['-o', o]),
];

/** The words that `ssh` has for a session: opened, refused, or a connection that is gone. */
const OPENED = /master session id: \d+/;
const REFUSED = /open refused|request failed/i;

/**
 * Starts `ssh` for one session and waits until the host has opened it. Its own words go to a log
 * apart, so nothing of them is in the output of the command.
 */
export async function openSession<T extends { exited: Promise<unknown> }>(
  { folder, isOpen }: Pick<Master, 'folder' | 'isOpen'>,
  launch: (log: string) => Promise<T>,
): Promise<T> {
  if (!isOpen()) throw offline();
  let opened: () => void = () => undefined;
  let refused = false;
  const there = new Promise<true>((resolve) => (opened = () => resolve(true)));
  const log = folder.log((line) => {
    if (OPENED.test(line)) opened();
    else if (REFUSED.test(line)) refused = true;
  });
  if (!log) throw new KodaError('host.busy');
  let child: T;
  try {
    child = await launch(log.path);
    // An end comes after every word that was said before it.
    const over = child.exited.then(async () => {
      await log.release();
      return false as const;
    });
    if (await Promise.race([there, over])) return child;
  } catch (error) {
    await log.release();
    throw error;
  }
  throw refused ? full() : isOpen() ? new KodaError('host.unreachable') : offline();
}

const finished = (stream: Readable) =>
  new Promise<void>((resolve) => {
    if (stream.closed || stream.readableEnded) return resolve();
    stream.once('end', resolve);
    stream.once('close', resolve);
  });

/** `ssh` ends with 255 for itself, and a command of the host may do so too. */
function endOf(
  exited: Promise<{ exitCode: number | null }>,
  outputs: readonly Readable[],
  alive: () => Promise<boolean>,
): HostChannel['exited'] {
  const done = Promise.all(outputs.map(finished));
  const end = exited.then(async ({ exitCode }) => {
    if ((exitCode === null || exitCode === 255) && !(await alive())) throw offline();
    await done;
    return { code: exitCode, signal: null };
  });
  end.catch(() => undefined);
  return end;
}

export async function startCommand(
  master: Master,
  client: SystemClient,
  alive: () => Promise<boolean>,
  command: string,
  { pty, forwardAgent }: Pick<ExecOptions, 'pty' | 'forwardAgent'>,
  /** Once the session is over, whether or not anybody read what it said. */
  ended: () => void,
): Promise<HostChannel> {
  const agent = forwardAgent ? ['-o', 'ForwardAgent=yes'] : [];
  if (pty) return startTerminal(master, client, alive, command, pty, ended);
  const child = await openSession(master, (log) =>
    spawnTool(client, 'ssh', [...joining(master.folder, log, agent), 'koda', '--', command], {
      stdin: 'pipe',
    }),
  );
  const { stdin, stdout, stderr } = child;
  if (!stdin || !stdout || !stderr) throw offline();
  child.exited.then(ended, ended);
  for (const stream of [stdin, stdout, stderr]) stream.on('error', () => undefined);
  return {
    ...{ stdin, stdout, stderr },
    exited: endOf(child.exited, [stdout, stderr], alive),
    resize: () => undefined,
    close: () => child.kill(),
  };
}

/**
 * `ssh` gives the terminal of the host the modes and the size of its own. The script of a terminal
 * is its first input: it is neither shown nor cut into lines (§5.6).
 */
const QUIET = `stty ${NO_RULES} && exec ssh "$@" 2> /dev/null`;

async function startTerminal(
  master: Master,
  client: SystemClient,
  alive: () => Promise<boolean>,
  command: string,
  { cols, rows, term }: NonNullable<ExecOptions['pty']>,
  ended: () => void,
): Promise<HostChannel> {
  const { terminal } = client;
  if (!terminal) throw new KodaError('host.mode_unavailable');
  const local: LocalTerminal = await openSession(master, (log) => {
    const args = joining(master.folder, log, ['-tt', '-o', 'RequestTTY=force']).filter(
      (option) => option !== '-T',
    );
    return terminal({
      command: '/bin/sh',
      args: ['-c', QUIET, 'ssh', ...args, 'koda', '--', command],
      env: { ...withoutAsking(client.env()), LC_ALL: 'C', TERM: term },
      ...{ cwd: client.cwd, cols, rows },
    });
  });
  local.exited.then(ended, ended);
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  stderr.end();
  void (async () => {
    for await (const chunk of local.output)
      if (!stdout.write(chunk)) await new Promise((resolve) => stdout.once('drain', resolve));
    stdout.end();
  })().catch(() => stdout.destroy());
  const stdin = new Writable({
    write(chunk: Buffer, _encoding, done) {
      try {
        local.write(chunk);
        done();
      } catch {
        done(offline());
      }
    },
  });
  for (const stream of [stdin, stdout]) stream.on('error', () => undefined);
  return {
    ...{ stdin, stdout, stderr },
    exited: endOf(local.exited, [stdout], alive),
    resize: local.resize,
    close: local.kill,
  };
}
