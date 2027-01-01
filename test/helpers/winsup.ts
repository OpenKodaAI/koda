import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { onTestFinished, vi } from 'vitest';
import { tempDir } from '../../src/core/kernel/testing';
import { ended, pathFor, run, start } from './program';

const NAME = 'koda-winsup';
export const SLOW = { timeout: 20_000, interval: 50 };
/** What a program needs to start at all. The rest of the environment is said by each test. */
export const KEEP = ['SystemRoot', 'PATH', 'ComSpec'];

/** One request, one answer. */
export async function ask(args: readonly string[], request: object, env: NodeJS.ProcessEnv = {}) {
  const done = await run(NAME, args, JSON.stringify(request) + '\n', env);
  return { ...done, answer: done.out === '' ? undefined : (JSON.parse(done.out) as unknown) };
}

/**
 * For `detach`: what it started lives on, and in wine it also holds the output of this process. So
 * the end of the output says nothing here, and the exit of the program does.
 */
export async function askDetached(what: 'run' | 'pty', request: object) {
  const child = start(NAME, ['detach', what]);
  let out = '';
  child.stdout.on('data', (part: Buffer) => (out += part.toString()));
  const code = new Promise<number | null>((done) => child.once('exit', done));
  child.stdin.write(JSON.stringify(request) + '\n');
  const ends = { code: await code };
  await vi.waitFor(() => expectText(out, '\n'), SLOW);
  for (const stream of child.stdio) stream?.destroy();
  return { ...ends, answer: JSON.parse(out) as unknown };
}

/** Many requests over one connection. */
export async function askFiles(...requests: object[]) {
  const input = requests.map((request) => JSON.stringify(request) + '\n').join('');
  const { code, out } = await run(NAME, ['fs'], input);
  const answers = out
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  return { code, answers };
}

/** A program that keeps its connection, with what it has written so far. */
export function connect(args: readonly string[], first: object, env: NodeJS.ProcessEnv = {}) {
  const child = start(NAME, args, env);
  child.stdin.on('error', () => undefined);
  let out = '';
  let err = '';
  child.stdout.on('data', (part: Buffer) => (out += part.toString()));
  child.stderr.on('data', (part: Buffer) => (err += part.toString()));
  child.stdin.write(JSON.stringify(first) + '\n');
  onTestFinished(() => void child.kill('SIGKILL'));
  return {
    out: () => out,
    err: () => err,
    send: (text: string) => child.stdin.write(text),
    hangUp: () => child.stdin.end(),
    end: ended(child),
    shows: (text: string) => vi.waitFor(() => expectText(out, text), SLOW),
  };
}

function expectText(all: string, text: string) {
  if (!all.includes(text))
    throw new Error(`${JSON.stringify(text)} is not in ${JSON.stringify(all)}`);
}

export const frame = (text: string) => {
  const data = Buffer.from(text).toString('base64');
  return `D${String(data.length).padStart(4, '0')}:${data}\n`;
};

/** A folder for the test, here and as the Windows program sees it. */
export function folder(...parts: string[]) {
  const dir = tempDir('koda-winsup-');
  onTestFinished(dir.cleanup);
  const here = join(dir.path, ...parts);
  mkdirSync(here, { recursive: true });
  const inside = (...more: string[]) => join(here, ...more);
  return { here, inside, there: (...more: string[]) => pathFor(inside(...more)) };
}
