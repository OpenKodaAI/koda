import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { closeSync, constants, openSync, writeSync } from 'node:fs';
import { Socket } from 'node:net';
import { join } from 'node:path';
import { KodaError } from '../../../kernel';
import type { ProxyRunner } from '../transport';
import { runTool } from './tools';

/**
 * The private folder of one connection: its control socket, the logs of its commands and the way
 * in which `ssh` asks Koda something. Nothing is written to a disk but the script below. A socket
 * has a short path at most, so the folder is the one for temporary files (R4865).
 */

/** Commands at the same time: the sessions of one server, and the ways through it. */
const LOGS = 32;
const END = 'koda-end';

/**
 * `ssh` starts it for the key of the server and for each question of a login. The answer goes the
 * way back through a pipe of this one call, so no secret is an argument or stands in a file.
 */
const ASK = `#!/bin/sh
umask 077
d=\${0%/*}
a=$d/a$$
mkfifo -- "$a" || exit 1
trap 'rm -f -- "$a"' EXIT
exec 3<> "$a"
if [ "$1" = koda-key ] && [ $# -eq 4 ]; then
  [ "$2" = HOSTNAME ] || exit 0
  printf '%s key %s %s\\n' "$$" "$3" "$4" > "$d/ask.in" || exit 1
else
  hex=$(printf %s "$1" | head -c 1500 | od -An -v -tx1 | tr -d ' \\n')
  printf '%s %s %s\\n' "$$" "\${SSH_ASKPASS_PROMPT:-text}" "$hex" > "$d/ask.in" || exit 1
fi
IFS= read -r answer <&3
case $answer in
  +*) printf '%s\\n' "\${answer#+}" ;;
  *) exit 1 ;;
esac
`;

export interface Question {
  kind: 'key' | 'text' | 'confirm' | 'none';
  text: string;
  /** Undefined is no answer: `ssh` goes on without one. */
  answer(text: string | undefined): void;
}

export interface CommandLog {
  path: string;
  /** Once every line of a command that has ended was given. The log is free for another one then. */
  release(): Promise<void>;
}

export interface Folder {
  control: string;
  /** The program that `ssh` asks. */
  asks: string;
  path(name: string): string;
  /** The log of one command. Undefined while every one is taken. */
  log(onLine: (line: string) => void): CommandLog | undefined;
  close(): Promise<void>;
}

interface Reader {
  give: ((line: string) => void) | undefined;
  say(line: string): void;
}

/** Both ends stay open here, so nobody waits to open one and no reader sees an end. */
function lines(path: string, give: (line: string) => void) {
  const fd = openSync(path, constants.O_RDWR | constants.O_NONBLOCK);
  let pipe: Socket;
  try {
    pipe = new Socket({ fd, readable: true, writable: false });
  } catch (error) {
    closeSync(fd);
    throw error;
  }
  let held = '';
  pipe.on('error', () => undefined);
  pipe.on('data', (chunk: Buffer) => {
    const parts = (held + chunk.toString('utf8')).split('\n');
    held = (parts.pop() ?? '').slice(-8_192);
    for (const part of parts) give(part.replace(/\r$/, ''));
  });
  return { close: () => pipe.destroy(), say: (line: string) => writeSync(fd, `${line}\n`) };
}

export async function openFolder(
  runner: ProxyRunner,
  tmp: string,
  onAsk: (question: Question) => void,
): Promise<Folder> {
  const root = await mkdtemp(join(tmp, 'koda-ssh-'));
  const path = (name: string) => join(root, name);
  const pipes: ReturnType<typeof lines>[] = [];
  const free: string[] = Array.from({ length: LOGS }, (_, at) => path(`log${at}`));
  const readers = new Map<string, Reader>();
  const waiting = new Map<string, Question>();

  async function close(): Promise<void> {
    // A question outlives the `ssh` that asked it, unless somebody ends it.
    for (const { answer } of [...waiting.values()]) answer(undefined);
    for (const pipe of pipes.splice(0)) pipe.close();
    await rm(root, { recursive: true, force: true });
  }
  function ask(line: string): void {
    const [, pid, kind, rest = ''] = /^(\d+) (key|text|confirm|none) (.*)$/.exec(line) ?? [];
    if (!pid || !kind) return;
    const question: Question = {
      kind: kind as Question['kind'],
      text: kind === 'key' ? rest : Buffer.from(rest, 'hex').toString('utf8'),
      answer(text) {
        // Only the call that asked has this pipe open. When it is gone, nobody waits.
        if (!waiting.delete(pid)) return;
        const words = text === undefined || /[\r\n]/.test(text) ? '-' : `+${text}`;
        try {
          const fd = openSync(path(`a${pid}`), constants.O_WRONLY | constants.O_NONBLOCK);
          try {
            writeSync(fd, `${words}\n`);
          } finally {
            closeSync(fd);
          }
        } catch {
          // Nobody waits any more.
        }
      },
    };
    waiting.set(pid, question);
    onAsk(question);
  }

  try {
    await writeFile(path('ask'), ASK, { mode: 0o700, flag: 'wx' });
    const { code } = await runTool(runner, 'mkfifo', ['-m', '600', path('ask.in'), ...free]);
    if (code !== 0) throw new KodaError('host.mode_unavailable', { detail: 'no pipes' });
    pipes.push(lines(path('ask.in'), ask));
  } catch (error) {
    await close();
    throw error;
  }
  return {
    control: path('ctl'),
    asks: path('ask'),
    path,
    log(onLine) {
      const file = free.shift();
      if (file === undefined) return undefined;
      let reader = readers.get(file);
      if (!reader) {
        const pipe = lines(file, (line) => reader?.give?.(line));
        reader = { give: undefined, say: pipe.say };
        pipes.push(pipe);
        readers.set(file, reader);
      }
      const own = reader;
      own.give = onLine;
      return {
        path: file,
        release: () =>
          new Promise((resolve) => {
            if (own.give !== onLine) return resolve();
            own.give = (line) => {
              if (line !== END) return onLine(line);
              own.give = undefined;
              free.push(file);
              resolve();
            };
            try {
              // It stands behind everything that the command wrote.
              own.say(END);
            } catch {
              // A log that is full or closed is not used again.
              own.give = undefined;
              resolve();
            }
          }),
      };
    },
    close,
  };
}
