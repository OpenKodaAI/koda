import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import type { CancelTimer, Clock } from '../../kernel';

/**
 * How a desktop asks the Core of a Windows host to end (R5074). Windows has no signal for a program
 * without a window or a console, and to end it from outside would skip what a Core still writes. So
 * the desktop puts a file into `run`, which only this user may write to.
 */
export const STOP_FILE = 'core.stop';
const LOOK_MS = 500;

/** Calls `stop` once, when the file is there. */
export function onStopFile(folder: string, clock: Clock, stop: () => void): () => void {
  const path = join(folder, STOP_FILE);
  let cancel: CancelTimer = () => undefined;
  const look = () => {
    if (lstatSync(path, { throwIfNoEntry: false })?.isFile()) return stop();
    cancel = clock.setTimer(LOOK_MS, look);
  };
  look();
  return () => cancel();
}
