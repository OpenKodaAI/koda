import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import * as z from 'zod';
import { EXIT_CODES } from '../kernel';

/**
 * `--detach` (L24b §5.13): the Core runs in a session of its own, so the end of the SSH channel that
 * started it does not reach it. The starter waits until it listens, and its exit code says whether
 * it does.
 */
const Said = z.object({ exit: z.int().min(0).max(255) });

export function runDetached(argv: readonly string[]): Promise<number> {
  const args = argv.filter((arg) => arg !== '--detach');
  const child = spawn(
    process.execPath,
    [...process.execArgv, ...process.argv.slice(1, 2), ...args],
    { detached: true, cwd: homedir(), stdio: ['ignore', 'ignore', 'ignore', 'ipc'] },
  );
  return new Promise((resolve) => {
    const end = (exit: number) => {
      if (child.connected) child.disconnect();
      child.unref();
      resolve(exit);
    };
    child.once('message', (message) => {
      const said = Said.safeParse(message);
      end(said.success ? said.data.exit : EXIT_CODES.internal);
    });
    child.once('error', () => end(EXIT_CODES.internal));
    child.once('exit', (exit) => end(exit === null || exit === 0 ? EXIT_CODES.internal : exit));
  });
}

/** Tells the one that started this process, if somebody did, and lets go of it. */
export function tellStarter(exit: number): void {
  if (!process.send || !process.connected) return;
  process.send({ exit }, undefined, undefined, () => {
    if (process.connected) process.disconnect?.();
  });
}
