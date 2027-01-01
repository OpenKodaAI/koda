import { PLATFORM_ENV } from '@koda/contracts/security/child-env';
import { KodaError, type Clock } from '../../kernel';
import type { HostChannel, HostCommand, HostEnd, HostFollow, HostLink } from '../ports';
import { begin, identityOf, listening, Refused, type Begun } from '../posix/start';
import { WINDOWS_COMMAND } from '../script';
import { HEART, plainChannel } from './frames';
import type { Tier, Words } from './launch';
import { placeOf } from './places';

/** Commands on a Windows host: what is asked of the supervisor, and what comes back (L24b §5.30). */

/** The variables of the connection that a program gets. Every other one is said in the request. */
const KEEP = [
  ...new Set([
    ...(PLATFORM_ENV['win32'] ?? []),
    ...['PATH', 'TEMP', 'TMP', 'USERNAME', 'HOMEDRIVE', 'HOMEPATH', 'CommonProgramFiles'],
  ]),
];
/** What `cmd.exe` calls the end by Ctrl+C or Ctrl+Break. */
const BY_CONSOLE = 0xc000013a;
/** A variable holds 32,767 characters, and the request of a terminal goes in one. */
const MAX_TYPED = 30_000;

/** Two spellings of one name are one variable here, and the last one counts. */
function variables(env: HostCommand['env']): string[] {
  const all = new Map<string, string>();
  for (const [name, value] of Object.entries(env)) all.set(name.toUpperCase(), `${name}=${value}`);
  return [...all.values()];
}

export const requestOf = (
  { argv, cwd, env, keep = [] }: HostCommand,
  more: object = {},
): object => ({
  ...more,
  argv,
  cwd: placeOf(cwd),
  keep: [...KEEP, ...keep],
  env: variables(env),
});

/** An end that was asked for, with the code that a POSIX shell gives it. */
const codeOf = (code: number | null) => (code === BY_CONSOLE ? 143 : code);

export interface WorkDeps {
  link: Pick<HostLink, 'exec'>;
  clock: Clock;
  tier: Tier;
  newMark(): string;
}

/** Starts one command of the supervisor and waits for its first word. */
export function ask(
  { link, clock, tier, newMark }: WorkDeps,
  words: Words,
  request: object,
  use: { class: 'control' | 'short' | 'long'; signal?: AbortSignal; forwardAgent?: boolean },
): Promise<Begun> {
  const mark = newMark();
  const script = tier.start(words) + JSON.stringify({ ...request, mark }) + '\n';
  return begin(link, clock, { ...use, command: WINDOWS_COMMAND, script, mark, on: 'stderr' });
}

/**
 * A program on the streams of its connection, with the code that its supervisor said. The code of
 * the request itself went through the shell of the user (R5579).
 */
export function streaming({ channel, last }: Begun): HostChannel {
  const exited = channel.exited.then(async (end) => {
    const code = /^end (\d{1,10})$/.exec(await last())?.[1];
    return code === undefined ? end : { ...end, code: codeOf(Number(code)) };
  });
  exited.catch(() => undefined);
  return { ...channel, exited };
}

/** The first line of the error output of `run --stream`, and the stream as it was. */
async function named(channel: HostChannel): Promise<{ line: string }> {
  const { stderr } = channel;
  return new Promise((resolve, reject) => {
    let held = Buffer.alloc(0);
    const look = () => {
      for (;;) {
        const part = stderr.read() as Buffer | null;
        if (part === null) return;
        held = Buffer.concat([held, part]);
        const at = held.indexOf(10);
        if (at === -1) continue;
        stderr.off('readable', look);
        stderr.unshift(held);
        return resolve({ line: held.subarray(0, at).toString('latin1') });
      }
    };
    stderr.on('readable', look);
    channel.exited.then(
      () => reject(new KodaError('host.unreachable', { detail: 'a program without a name' })),
      reject,
    );
  });
}

/** A durable command, from its start or from where the desktop stopped. */
export const followed = async (starting: Promise<Begun>): Promise<HostFollow> => {
  const follow = listening(await starting);
  const ended = follow.ended.then((end): HostEnd => ({ ...end, code: codeOf(end.code) }));
  ended.catch(() => undefined);
  return { ...follow, ended };
};

/**
 * Where nothing may outlive its connection (`windows.detach` is `none`): the command runs, ends with
 * the link and leaves no files.
 */
export async function attached(
  deps: WorkDeps,
  request: object,
  input: Uint8Array | undefined,
  signal: AbortSignal | undefined,
): Promise<HostFollow> {
  const use = { class: 'long', ...(signal ? { signal } : {}) } as const;
  const channel = streaming(await ask(deps, ['run', '--stream'], request, use));
  channel.stdin.write(HEART);
  const { line } = await named(channel);
  const identity = identityOf(line);
  if (!identity) {
    channel.close();
    throw new KodaError('host.unreachable', { detail: 'the process of a command' });
  }
  const plain = plainChannel(channel, deps.clock, input);
  const ended = plain.exited.then(({ code }): HostEnd => ({ code, full: false }));
  ended.catch(() => undefined);
  const { stdout, stderr } = plain;
  return { identity, stdout, stderr, ended, leave: () => plain.close() };
}

/** What goes to the keyboard of a terminal before its program is there. */
export function typed(tier: Tier, request: object): string {
  const text = JSON.stringify(request);
  if (text.length > MAX_TYPED) throw new Refused('too_long');
  const line = Buffer.from(text, 'utf8').toString('base64');
  return tier.console().trimEnd() + '\r' + line + '\r';
}
