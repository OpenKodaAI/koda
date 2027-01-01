import { lookup } from 'node:dns/promises';
import { connect, type Socket } from 'node:net';
import { win32 } from 'node:path';
import { Duplex, type Readable, type Writable } from 'node:stream';
import type { Clock } from '../../kernel';
import { batchArguments, type ProcessSpawner } from '../../processes';
import { unreachable } from './failure';

/** The bytes under the SSH protocol: a socket, or a command that the user confirmed (§5.1). */

export interface Dialer {
  /** Fails when the name has no address. */
  resolve(host: string): Promise<void>;
  connect(to: { host: string; port: number }, signal: AbortSignal): Promise<Duplex>;
}

export const DIAL_MS = { resolve: 5_000, connect: 10_000, proxy: 10_000 } as const;

export const systemDialer: Dialer = {
  async resolve(host) {
    await lookup(host);
  },
  connect: ({ host, port }, signal) =>
    new Promise<Socket>((resolve, reject) => {
      const socket = connect({ host, port, noDelay: true });
      const stop = () => socket.destroy(new Error('stopped'));
      const failed = (error: Error) => {
        signal.removeEventListener('abort', stop);
        reject(unreachable((error as NodeJS.ErrnoException).code ?? 'no connection'));
      };
      socket.once('error', failed);
      socket.once('connect', () => {
        signal.removeEventListener('abort', stop);
        socket.off('error', failed);
        // The SSH client has its own listener later. Until then an error must not be fatal.
        socket.on('error', () => undefined);
        resolve(socket);
      });
      if (signal.aborted) stop();
      else signal.addEventListener('abort', stop, { once: true });
    }),
};

/** Ends `work` after `ms`, and with the attempt. */
export function within<T>(
  clock: Clock,
  ms: number,
  signal: AbortSignal,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const stop = new AbortController();
  const both = AbortSignal.any([signal, stop.signal]);
  return new Promise<T>((resolve, reject) => {
    const cancel = clock.setTimer(ms, () => {
      stop.abort();
      reject(unreachable('no answer in time'));
    });
    work(both).then(
      (value) => {
        cancel();
        resolve(value);
      },
      (error: unknown) => {
        cancel();
        reject(error instanceof Error ? error : unreachable('unknown'));
      },
    );
  });
}

/** Both pipes of a command as one stream. */
export class Pipes extends Duplex {
  constructor(
    private readonly input: Writable,
    private readonly output: Readable,
  ) {
    super();
    output.on('data', (chunk: Buffer) => {
      if (!this.push(chunk)) output.pause();
    });
    output.on('end', () => this.push(null));
    output.on('error', () => this.destroy());
    input.on('error', () => this.destroy());
  }
  override _read(): void {
    this.output.resume();
  }
  override _write(chunk: Buffer, _encoding: BufferEncoding, done: () => void): void {
    if (this.input.write(chunk)) done();
    else this.input.once('drain', done);
  }
  override _final(done: () => void): void {
    this.input.end();
    done();
  }
  override _destroy(_error: Error | null, done: () => void): void {
    this.input.destroy();
    this.output.destroy();
    done();
  }
}

export interface ProxyRunner {
  spawner: ProcessSpawner;
  /** Allow-listed, with the socket of the agent. */
  env(): Readonly<Record<string, string>>;
  cwd: string;
  platform: NodeJS.Platform;
}

/** As a Windows program splits its command line: quotes group, `\\` escapes only a quote. */
export function splitWindowsCommand(text: string): string[] {
  const words: string[] = [];
  let word: string | undefined;
  let quoted = false;
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at] ?? '';
    const slashes = /^\\+(?=")/.exec(text.slice(at))?.[0].length ?? 0;
    if (slashes > 0) {
      word = (word ?? '') + '\\'.repeat(slashes >> 1);
      at += slashes - 1;
      if (slashes % 2 === 0) continue;
      word += '"';
      at += 1;
    } else if (char === '"') {
      quoted = !quoted;
      word ??= '';
    } else if (/\s/.test(char) && !quoted) {
      if (word !== undefined) words.push(word);
      word = undefined;
    } else word = (word ?? '') + char;
  }
  if (word !== undefined) words.push(word);
  return words;
}

/**
 * OpenSSH hands the text to the shell. Windows has no such rule that quotes survive, so there the
 * words go to the program itself, and a batch file through the line that is made for one.
 */
function launchOf(command: string, { platform, env }: ProxyRunner) {
  const own = env();
  if (platform !== 'win32')
    return { command: '/bin/sh', args: ['-c', `exec ${command}`], env: own };
  const [file = '', ...args] = splitWindowsCommand(command);
  if (!/\.(bat|cmd)$/i.test(file)) return { command: file, args, env: own };
  const shell = win32.join(own['SystemRoot'] ?? 'C:\\Windows', 'System32', 'cmd.exe');
  // The text is one line of a file, so every word of it can be written.
  return { command: shell, args: batchArguments(file, args) ?? [], env: own };
}

/** Runs the exact text that the user confirmed. */
export async function startProxyCommand(command: string, runner: ProxyRunner): Promise<Duplex> {
  const child = await runner.spawner.spawn({
    owner: 'tool',
    runId: null,
    stepId: null,
    ...launchOf(command, runner),
    cwd: runner.cwd,
    sandboxed: false,
  });
  const { stdin, stdout } = child;
  if (!stdin || !stdout) throw unreachable('no pipes');
  // Its words may name anything, so they go nowhere.
  child.stderr?.resume();
  const stream = new Pipes(stdin, stdout);
  stream.on('error', () => undefined);
  stream.once('close', () => void child.stop().catch(() => undefined));
  void child.exited.then(() => stream.destroy());
  return stream;
}
