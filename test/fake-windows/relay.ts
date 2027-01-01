import { execFileSync, spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo, type Socket } from 'node:net';
import { delimiter, join, resolve } from 'node:path';

const COMPILER = 'x86_64-w64-mingw32-gcc';
/** The compiler of the helpers of Windows is there, so a test can have a program of its own. */
export const canBuild = (process.env['PATH'] ?? '')
  .split(delimiter)
  .some((folder) => existsSync(join(folder, COMPILER)));

/** The words of a line as the programs of Windows read them. A backslash counts before a quote. */
export function wordsOf(line: string): string[] {
  const words: string[] = [];
  const word = /\s*((?:"(?:\\[\s\S]|[^"\\])*"|\\"|[^\s"])+)/y;
  for (let found; (found = word.exec(line));)
    words.push(
      (found[1] ?? '').replace(/(\\*)("?)/g, (_, slashes: string, quote: string) =>
        quote === ''
          ? slashes
          : '\\'.repeat(Math.floor(slashes.length / 2)) + (slashes.length % 2 ? '"' : ''),
      ),
    );
  return words;
}

export interface Called {
  args: string[];
  cwd: string;
  /** `CLAUDE_CONFIG_DIR`, or nothing. */
  configDir: string;
}

/**
 * `<name>.exe` in this folder, which wine runs, for a program of this computer. The streams go over
 * a port of this computer. When the one is ended, so is the other.
 */
export async function windowsProgram(
  folder: string,
  name: string,
  program: (called: Called) => {
    file: string;
    args: string[];
    env: NodeJS.ProcessEnv;
    cwd: string;
  },
): Promise<{ close(): void }> {
  const source = resolve(import.meta.dirname, 'relay.c');
  execFileSync(COMPILER, ['-O1', '-o', join(folder, `${name}.exe`), source, '-lws2_32']);
  const open = new Set<Socket>();
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    open.add(socket);
    let head = Buffer.alloc(0);
    socket.on('error', () => undefined).on('close', () => open.delete(socket));
    socket.on('data', function first(chunk: Buffer) {
      head = Buffer.concat([head, chunk]);
      const [line, cwd, configDir, ...rest] = head.toString('utf8').split('\n');
      if (rest.length === 0) return;
      socket.off('data', first);
      const [, ...args] = wordsOf(line ?? '');
      const use = program({ args, cwd: cwd ?? '', configDir: configDir ?? '' });
      const child = spawn(use.file, use.args, { cwd: use.cwd, env: use.env });
      child.on('error', () => socket.destroy());
      child.stdin.on('error', () => undefined);
      child.stderr.resume();
      child.stdin.write(rest.join('\n'));
      socket.pipe(child.stdin);
      child.stdout.pipe(socket);
      socket.on('close', () => child.kill('SIGKILL'));
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  writeFileSync(join(folder, `${name}.port`), String((server.address() as AddressInfo).port));
  return {
    close() {
      server.close();
      for (const socket of open) socket.destroy();
    },
  };
}
