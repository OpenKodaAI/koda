import type { Clock } from '../../kernel';
import { KodaError } from '../../kernel';
import type {
  ExecOptions,
  HostChannel,
  HostEnd,
  HostFollow,
  HostIdentity,
  HostLink,
} from '../ports';
import { POSIX_COMMAND } from '../script';
import { marked } from './marked';

/** How long a host may take until a script answers. It only sets up its work until then. */
const ANSWER_MS = 30_000;

/** Why a script did not start its command. */
export class Refused extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

export interface Begun {
  channel: HostChannel;
  /** What the first line said. */
  first: string;
  /** What the last line said, once the output with the lines was read to its end. */
  last(): Promise<string>;
}

/** Starts a script with a command and waits for its first word. The streams have no words in them. */
export async function begin(
  link: Pick<HostLink, 'exec'>,
  clock: Clock,
  options: ExecOptions & {
    script: string;
    mark: string;
    /** The fixed command of the host. */
    command?: string;
    /** Which output has the first word. A terminal has only one. */
    on: 'stdout' | 'stderr';
  },
): Promise<Begun> {
  const { script, mark, on, command = POSIX_COMMAND, ...exec } = options;
  const channel = await link.exec(command, exec);
  channel.stdin.on('error', () => undefined);
  let last: string | undefined;
  let heard: (words: string) => void = () => undefined;
  const said = new Promise<string>((resolve) => (heard = resolve));
  let drained: () => void = () => undefined;
  const end = new Promise<void>((resolve) => (drained = resolve));
  const speak = (words: string) => {
    last = words;
    heard(words);
  };
  const stdout = marked(channel.stdout, mark, on === 'stdout' ? speak : () => undefined);
  const stderr = marked(channel.stderr, mark, on === 'stderr' ? speak : () => undefined);
  (on === 'stdout' ? stdout : stderr).once('finish', () => drained());
  // A connection that is lost ends its channels without a word.
  const finish = () => {
    stdout.end();
    stderr.end();
  };
  channel.exited.then(
    () => undefined,
    () => finish(),
  );
  channel.stdin.write(script);
  let cancel: () => void = () => undefined;
  const { signal } = options;
  const stopped = new Promise<never>((_, reject) => {
    cancel = clock.setTimer(ANSWER_MS, () =>
      reject(new KodaError('host.unreachable', { detail: 'no answer to a command' })),
    );
    signal?.addEventListener('abort', () => reject(new KodaError('rpc.cancelled')), { once: true });
    channel.exited.then(
      () => reject(new KodaError('host.unreachable', { detail: 'a command without an answer' })),
      reject,
    );
  });
  stopped.catch(() => undefined);
  try {
    const first = await Promise.race([said, stopped]);
    const refused = /^fail ([a-z_]{1,32})$/.exec(first);
    if (refused) throw new Refused(refused[1] ?? '');
    return {
      channel: { ...channel, stdout, stderr },
      first,
      last: () => end.then(() => last ?? first),
    };
  } catch (error) {
    channel.close();
    stdout.resume();
    stderr.resume();
    throw error;
  } finally {
    cancel();
  }
}

export function identityOf(text: string): HostIdentity | undefined {
  const found = /^(\d{1,10}) (\d{1,16})$/.exec(text);
  const [pgid, startTime] = [Number(found?.[1]), Number(found?.[2])];
  return found && pgid > 1 && Number.isSafeInteger(startTime) ? { pgid, startTime } : undefined;
}

/** A command that this channel only listens to. */
export function listening({ channel, first, last }: Begun): HostFollow {
  const identity = identityOf(first);
  if (!identity) {
    channel.close();
    throw new KodaError('host.unreachable', { detail: 'the process of a command' });
  }
  const ended = channel.exited.then(async (): Promise<HostEnd> => {
    const end = /^end (\d{1,10}|lost) ?(full)?$/.exec(await last());
    // The one that listens ended, and not the command.
    if (!end) throw new KodaError('host.offline');
    return { code: end[1] === 'lost' ? null : Number(end[1]), full: end[2] === 'full' };
  });
  ended.catch(() => undefined);
  const { stdout, stderr } = channel;
  return { identity, stdout, stderr, ended, leave: () => channel.close() };
}
