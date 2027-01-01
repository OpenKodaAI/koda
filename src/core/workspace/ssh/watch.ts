import { createInterface } from 'node:readline';
import { matchesGlob, posix } from 'node:path';
import type { HostDriver } from '../../hosts';
import { quoted, type Clock } from '../../kernel';
import type { WatchEvent, WatchHandle } from '../ports';
import { superviseRuntime } from '../streaming/pipe';
import type { HostProcessEnv } from './process-env';

/**
 * Changes below a folder of a host (L24b §5.5). A program of the host tells them when it has one.
 * Otherwise the host compares its own files with a stamp, so no list of them crosses the link.
 */

/** Five seconds for every 10,000 entries. */
const MS_PER_ENTRY = 0.5;
/** The size of a tree changes slowly, and counting it costs as much as a look. */
const COUNT_EVERY = 20;
/** More names than this say nothing more. The folder as a whole has changed. */
const MAX_NAMES = 1_000;

const PROGRAMS = {
  linux: [
    'inotifywait',
    '-m',
    '-r',
    '-q',
    '--format',
    '%e|%w%f',
    '-e',
    'close_write,create,delete,move',
  ],
  darwin: ['fswatch', '-r'],
} as const;

export interface WatchEnv {
  processes: HostProcessEnv;
  clock: Clock;
  /** What the host was seen to have. */
  native(): boolean;
  /** The setting `hosts.watchPollSeconds`, in milliseconds. */
  pollMs(): number;
}

const look = (options: { root: string; stamp: string; recursive: boolean; count: boolean }) => {
  const [stamp, next] = [quoted(options.stamp), quoted(options.stamp + '.next')];
  const depth = options.recursive ? '' : '-maxdepth 1 ';
  return `cd -- ${quoted(options.root)} || exit 3
: > ${next} || exit 4
if [ -f ${stamp} ]; then
  echo seen
  find . ${depth}-name .git -newer ${stamp} -print -prune -o -name .git -prune -o -newer ${stamp} -print 2> /dev/null | head -n ${MAX_NAMES + 1}
fi
mv -f -- ${next} ${stamp}
${options.count ? `echo "/count $(find . ${depth}-name .git -prune -o -print 2> /dev/null | wc -l)"\n` : ''}`;
};

export function watchOnHost(
  env: WatchEnv,
  path: string,
  opts: { recursive: boolean; ignore: readonly string[] },
  onEvent: (event: WatchEvent) => void,
): WatchHandle {
  const over = new AbortController();
  const { signal } = over;
  let native = env.native();
  let entries = 0;
  const interval = () => Math.max(env.pollMs(), Math.round(entries * MS_PER_ENTRY));

  const emit = (kind: WatchEvent['kind'], name: string | null) => {
    if (signal.aborted) return;
    if (name !== null && opts.ignore.some((glob) => matchesGlob(name, glob))) return;
    onEvent({ kind, path: name });
  };
  const nap = (ms: number) =>
    new Promise<void>((resolve) => {
      const stop = () => {
        cancel();
        resolve();
      };
      const cancel = env.clock.setTimer(ms, () => {
        signal.removeEventListener('abort', stop);
        resolve();
      });
      signal.addEventListener('abort', stop, { once: true });
    });

  /** Follows the program of the host. False when that ends by itself: it cannot watch this. */
  async function listen(driver: HostDriver): Promise<boolean> {
    const program = driver.os === 'darwin' ? PROGRAMS.darwin : PROGRAMS.linux;
    const argv = [...program.filter((word) => opts.recursive || word !== '-r'), path];
    const channel = await driver.pipes(
      env.processes.rows.newId(),
      { argv, cwd: '/', env: {} },
      signal,
    );
    const { stdout } = channel;
    const exited = channel.exited.then(({ code, signal: name }) => ({
      exitCode: name ? null : code,
      signal: name,
    }));
    const running = await superviseRuntime({ ...channel, exited }, env.clock, signal);
    // What happened before the first line is not told by the program.
    emit('change', null);
    for await (const line of createInterface({ input: stdout, crlfDelay: Infinity })) {
      const [events, file] = program === PROGRAMS.linux ? split(line) : ['', line];
      if (file === undefined) continue;
      const name = posix.relative(path, file);
      emit(/CREATE|DELETE|MOVED/.test(events) ? 'rename' : 'change', name === '' ? null : name);
    }
    return running.exited.then(
      () => false,
      () => true,
    );
  }

  async function poll(driver: HostDriver): Promise<void> {
    const stamp = posix.join(driver.scratch, `${env.processes.rows.newId()}.seen`);
    const clean = () =>
      driver.script(`rm -f -- ${quoted(stamp)} ${quoted(stamp + '.next')}\n`, {
        timeoutMs: 10_000,
        signal: new AbortController().signal,
      });
    try {
      for (let round = 0; !signal.aborted; round += 1) {
        const count = round % COUNT_EVERY === 0;
        const { stdout, code } = await driver.script(
          look({ root: path, stamp, recursive: opts.recursive, count }),
          { timeoutMs: 60_000, signal },
        );
        if (code !== 0) return await nap(interval());
        const lines = stdout.split('\n').filter((line) => line !== '');
        const names = lines.filter((line) => line.startsWith('.'));
        const size = lines.find((line) => line.startsWith('/count '));
        if (size) entries = Number(size.slice(7)) || 0;
        // The first look has nothing to compare with. It stands for what came before it.
        if (!lines.includes('seen') || names.length > MAX_NAMES) emit('change', null);
        else for (const name of names) emit('change', name === '.' ? null : name.slice(2));
        await nap(interval());
      }
    } finally {
      if (signal.aborted) await clean().catch(() => undefined);
    }
  }

  async function run() {
    while (!signal.aborted) {
      const driver = await env.processes.whenUp(signal);
      try {
        if (driver.native) {
          await driver.native.watch(path, { everyMs: interval(), signal }, (kind, name) => {
            if (opts.recursive || !name?.includes('/')) emit(kind, name);
          });
          await nap(interval());
          continue;
        }
        if (native) native = await listen(driver);
        if (!native) await poll(driver);
      } catch {
        // The connection is gone, or the folder is. Either way the next look tells.
        await nap(interval());
      }
    }
  }
  void run().catch(() => undefined);

  return {
    get mode() {
      return native ? ('native' as const) : ('polling' as const);
    },
    get pollIntervalMs() {
      return native ? null : interval();
    },
    [Symbol.dispose]: () => over.abort(),
  };
}

function split(line: string): [string, string | undefined] {
  const at = line.indexOf('|');
  return at === -1 ? ['', undefined] : [line.slice(0, at), line.slice(at + 1)];
}
