import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * Starts a program that `scripts/helpers.mjs` built. `KODA_HELPERS_TARGET` names another system than
 * this one, and `KODA_HELPERS_RUNNER` is then the program that can run its files (wine).
 */
const root = resolve(import.meta.dirname, '../..');
export const target = process.env.KODA_HELPERS_TARGET ?? `${process.platform}-${process.arch}`;
export const windows = target.startsWith('win32');
const dir = join(root, process.env.KODA_HELPERS_DIR ?? 'out/helpers', target);
const runner = process.env.KODA_HELPERS_RUNNER;

/** `Koda Desk.app` of a Mac, before the build made one file of it (L29 §5.2). */
export const deskApp = join(dir, 'app', 'Koda Desk.app');

export function program(name: string): string {
  const own = target.startsWith('darwin') && name === 'koda-desk';
  const file = own
    ? join(deskApp, 'Contents/MacOS', name)
    : join(dir, windows ? name + '.exe' : name);
  if (!existsSync(file)) throw new Error(`${file} is missing. Run \`pnpm helpers\` first.`);
  return file;
}

/** Wine shows the file system of the machine as drive Z. */
export const pathFor = (file: string) =>
  windows && runner ? 'Z:' + file.replaceAll('/', '\\') : file;

export const start = (name: string, args: readonly string[], env: NodeJS.ProcessEnv = {}) =>
  startFile(program(name), args, env);

/** Any program of the system that the helpers were built for. */
export function startFile(file: string, args: readonly string[], env: NodeJS.ProcessEnv = {}) {
  const [command, all] = runner ? [runner, [file, ...args]] : [file, args];
  const inherited = windows ? { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH } : {};
  return spawn(command, all, { env: { ...inherited, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
}

export interface Ended {
  code: number | null;
  out: string;
  err: string;
}

export function ended(child: ReturnType<typeof start>): Promise<Ended> {
  const out: Buffer[] = [];
  const err: Buffer[] = [];
  child.stdout.on('data', (part: Buffer) => out.push(part));
  child.stderr.on('data', (part: Buffer) => err.push(part));
  return new Promise((done, fail) => {
    child.on('error', fail);
    child.on('close', (code) =>
      done({ code, out: Buffer.concat(out).toString(), err: Buffer.concat(err).toString() }),
    );
  });
}

export function run(
  name: string,
  args: readonly string[],
  input: string | Buffer,
  env: NodeJS.ProcessEnv = {},
): Promise<Ended> {
  const child = start(name, args, env);
  // A program that refuses its arguments ends before it reads.
  child.stdin.on('error', () => undefined);
  child.stdin.end(input);
  return ended(child);
}
