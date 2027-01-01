import type { Readable } from 'node:stream';
import type { HostDriver } from '../../hosts';
import { KodaError, quoted, type Clock } from '../../kernel';

/**
 * The credential helper of Git on a host (L20 §5.6, L24b §5.5). A private folder has the program
 * that Git starts and two pipes. What Git asks comes here, and the answer goes back over the
 * encrypted channel into a pipe: it is in no file, no argument and no variable of the host.
 */

/** Git asks a few lines. A longer request is none of its own. */
const MAX_REQUEST = 16_384;
const ANSWER_MS = 20_000;
/** The folder is there for one command. */
export const BRIDGE_MS = 120_000;

/**
 * What Git starts. Two of them take turns. The shell makes the file of the turn itself, because the
 * `mkdir` of uutils can say yes to both (R5629). Each one gives its number with the question and
 * reads over an answer that was for another one.
 */
const HELPER = `#!/bin/sh
[ "$1" = get ] || exit 0
d=\${0%/*}
until ( set -C; : > "$d/turn" ) 2> /dev/null; do
  [ -p "$d/ask" ] || exit 1
  sleep 0.1 2> /dev/null || sleep 1
done
trap 'rm -f -- "$d/turn" 2> /dev/null' EXIT
trap 'exit 1' HUP INT TERM
{ printf 'koda=%s\\n' "$$"; cat; printf '\\n\\n'; } > "$d/ask" || exit 1
mine=
while IFS= read -r line; do
  case $line in
    "koda=$$") mine=1 ;;
    koda=*) mine= ;;
    '') [ -z "$mine" ] || break ;;
    *) [ -z "$mine" ] || printf '%s\\n' "$line" ;;
  esac
done < "$d/answer"
`;

/**
 * Makes the folder, tells each question and takes the folder away with itself. Both pipes stay open
 * here, so nobody waits to open one. A helper that still waits at the end gets an empty answer.
 */
const BRIDGE = `d=$1
umask 077
find "\${d%/*}" -maxdepth 1 -type d -name '*.cred.d' -mmin +10 -exec rm -rf -- {} + 2> /dev/null
mkdir -- "$d" || exit 1
k=
over() {
  trap '' HUP INT TERM
  [ -z "$k" ] || kill "$k" 2> /dev/null
  # First the folder and then the pipe: to open a pipe that nobody holds takes for ever.
  rm -rf -- "$d"
  exec 5>&-
}
trap over EXIT
trap 'exit 0' HUP INT TERM PIPE
mkfifo -- "$d/ask" "$d/answer" || exit 1
printf '%s' "$2" > "$d/credential" && chmod 700 "$d/credential" || exit 1
exec 5<> "$d/answer" 6<> "$d/ask"
echo ready
(
  trap - EXIT HUP INT TERM PIPE
  # The one above keeps this pipe open. When it was killed, nobody does, and this ends too.
  exec 5>&- 6>&-
  while IFS= read -r line; do printf ' %s\\n' "$line" || exit 0; done
) < "$d/ask" &
k=$!
wait "$k"
`;

export interface HostBridge {
  helperPath: string;
  /** After it the host has no folder of this call, unless the link is gone: then it goes alone. */
  dispose(): Promise<void>;
}

export async function hostCredentialBridge(
  driver: Pick<HostDriver, 'run' | 'script' | 'scratch' | 'home'>,
  clock: Clock,
  options: {
    /** A name that no other call has. */
    id: string;
    signal: AbortSignal;
    /** The answer in the words of Git. Empty for a request that gets none. */
    answer(request: string): Promise<string>;
  },
): Promise<HostBridge> {
  const { id, signal, answer } = options;
  if (!/^[A-Za-z0-9_]{8,64}$/.test(id)) throw new KodaError('core.internal');
  const folder = `${driver.scratch}/${id}.cred.d`;
  const over = new AbortController();
  const live = AbortSignal.any([signal, over.signal]);
  const command = {
    argv: ['/bin/sh', '-c', BRIDGE, 'koda', folder, HELPER],
    cwd: driver.home,
    env: {},
  };
  const channel = await driver.run(command, { class: 'long', signal });
  channel.stderr.resume();
  channel.exited.catch(() => undefined);

  async function reply(asked: string, words: string): Promise<void> {
    // Only a `printf` of the shell itself keeps the token out of the process list.
    const text = `umask 077
[ "$(command -v printf)" = printf ] || exit 1
[ -p ${quoted(folder)}/answer ] || exit 1
printf 'koda=%s\\n%s\\n\\n' ${asked} ${quoted(words.trimEnd())} > ${quoted(folder)}/answer
`;
    await driver.script(text, { timeoutMs: ANSWER_MS, signal: live });
  }
  async function serve(request: string): Promise<void> {
    const [first = '', ...rest] = request.split('\n');
    const asked = /^koda=(\d{1,10})$/.exec(first)?.[1];
    if (!asked) return;
    const words = await answer(`${rest.join('\n')}\n\n`).catch(() => '');
    if (!live.aborted) await reply(asked, words);
  }

  let closing: Promise<void> | undefined;
  function dispose(): Promise<void> {
    signal.removeEventListener('abort', abort);
    cancel();
    over.abort();
    return (closing ??= close());
  }
  async function close() {
    channel.close();
    await channel.exited.catch(() => undefined);
    // The program takes its folder away. It may have been killed before it could.
    // Then nobody holds the pipe of the answers, and a helper can stand before it.
    const gone = `a=${quoted(folder)}/answer
[ ! -p "$a" ] || : <> "$a"
rm -rf -- ${quoted(folder)}
`;
    await driver
      .script(gone, { timeoutMs: ANSWER_MS, signal: AbortSignal.timeout(ANSWER_MS) })
      .catch(() => undefined);
  }
  const abort = () => void dispose();
  const cancel = clock.setTimer(BRIDGE_MS, abort);
  signal.addEventListener('abort', abort, { once: true });

  try {
    await listen(channel.stdout, (request) => void serve(request).catch(() => undefined), abort);
    if (signal.aborted) throw new KodaError('rpc.cancelled');
    return { helperPath: `${folder}/credential`, dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}

/** Resolves when the folder is there. Each question then comes as its lines, one space before each. */
function listen(from: Readable, give: (request: string) => void, stop: () => void): Promise<void> {
  return new Promise((resolve, reject) => {
    let ready = false;
    let held = '';
    let lines: string[] = [];
    let size = 0;
    const line = (text: string) => {
      if (!ready) {
        if (text !== 'ready') return;
        ready = true;
        return resolve();
      }
      if (text !== ' ') {
        size += text.length;
        if (size > MAX_REQUEST) return stop();
        lines.push(text.slice(1));
      } else if (lines.length > 0) {
        give(lines.join('\n'));
        lines = [];
        size = 0;
      }
    };
    from.on('data', (chunk: Buffer) => {
      held += chunk.toString('utf8');
      if (held.length > 2 * MAX_REQUEST) return stop();
      const parts = held.split('\n');
      held = parts.pop() ?? '';
      parts.forEach(line);
    });
    from.once('error', () => undefined);
    from.once('close', () =>
      reject(new KodaError('host.home_denied', { params: { reason: 'failed' } })),
    );
  });
}
