import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readTarGz } from '../../scripts/host-bundle/archive';
import { packRelay } from '../../scripts/build-relay';

/** The relay as its owner gets it: packed, taken out of its archive, and started as a program. */

/** Stands in for the app of the phone. `pnpm build:relay` takes the real one. */
const SHELL = {
  'index.html': '<!doctype html><title>Koda</title><script src="./assets/app-1.js"></script>',
  'assets/app-1.js': 'export const app = 1;\n',
  'sw.js': 'self.skipWaiting();\n',
  'manifest.webmanifest': '{"name":"Koda"}',
};

export async function unpackRelay(folder: string) {
  const shell = join(folder, 'pwa');
  for (const [name, text] of Object.entries(SHELL)) {
    mkdirSync(dirname(join(shell, name)), { recursive: true });
    writeFileSync(join(shell, name), text);
  }
  const { archive } = await packRelay({ shell, out: join(folder, 'release') });
  const home = join(folder, 'installed');
  for (const { path, data, kind } of readTarGz(readFileSync(archive))) {
    if (kind !== 'file' || !path.startsWith('package/')) throw new Error(`in the archive: ${path}`);
    const file = join(home, path.slice('package/'.length));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, data);
  }
  return { home, shell: SHELL };
}

/** Every file with its SHA-256. */
export const contentsOf = (folder: string) =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .sort()
    .map((path) => [path, createHash('sha256').update(readFileSync(path)).digest('hex')]);

/** Node refuses it every write, every child process and every native module. */
export function runRelay(home: string, args: readonly string[]) {
  const flags = ['--permission', '--allow-fs-read=*'];
  const child = spawn(process.execPath, [...flags, join(home, 'koda-relay.js'), ...args], {
    cwd: home,
    env: { NODE_NO_WARNINGS: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (part: Buffer) => (output += part.toString()));
  child.stderr.on('data', (part: Buffer) => (output += part.toString()));
  const ended = new Promise<number | null>((resolve) => child.once('close', resolve));
  return {
    said: () => output,
    ended,
    signal: (name: NodeJS.Signals) => child.kill(name),
    /** The port, once it listens. Rejects when it ends before. */
    async port(): Promise<number> {
      for (;;) {
        const port = /listening.*?port\W+(\d+)/.exec(output)?.[1];
        if (port !== undefined) return Number(port);
        const over = await Promise.race([
          ended.then(() => true),
          new Promise<false>((resolve) => child.stdout.once('data', () => resolve(false))),
        ]);
        if (over) throw new Error('the relay did not start: ' + output);
      }
    },
    async stop(): Promise<number | null> {
      child.kill('SIGTERM');
      return ended;
    },
  };
}
