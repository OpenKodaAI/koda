import * as z from 'zod';
import type { MainClock } from './crash-history';

/** L01 §3.6: the uninstaller waits no longer. */
export const REMOVAL_LIMIT_MS = 60_000;
/** Of this, for the Core to stop. */
const STOP_MS = 5_000;

const StepsSchema = z.object({
  steps: z.array(z.object({ key: z.string().max(128), ok: z.boolean() })).max(100),
});

/** `app.prepareRemoval` of L29 as the windowless client calls it. */
export type PrepareRemoval = (input: { wipeData: boolean; forgetHosts: false }) => Promise<unknown>;

/** `--prepare-removal [--wipe-data]`. Undefined: a usual start. */
export function removalFlags(argv: readonly string[]): { wipeData: boolean } | undefined {
  if (!argv.includes('--prepare-removal')) return undefined;
  return { wipeData: argv.includes('--wipe-data') };
}

/**
 * Runs the clean-up of the uninstaller and gives the exit code of the process (L01 §3.6). It opens
 * no window. `connect` starts the Core and resolves with its procedure when the Core serves.
 */
export async function prepareRemoval(deps: {
  clock: MainClock;
  wipeData: boolean;
  /** False when Koda runs already. */
  lock(): boolean;
  connect(): Promise<PrepareRemoval>;
  stop(deadlineMs: number): Promise<void>;
  /** After a wipe, when the Core has ended: deletes the files that its next start would delete. */
  finish(): boolean;
  print(line: string): void;
}): Promise<number> {
  const { clock, print } = deps;
  if (!deps.lock()) {
    print('prepare-removal: Koda is running; quit it first');
    return 1;
  }
  let code = 1;
  let wiped = false;
  let cancel: () => void = () => undefined;
  const late = new Promise<'late'>((resolve) => {
    cancel = clock.setTimer(REMOVAL_LIMIT_MS - STOP_MS, () => resolve('late'));
  });
  try {
    const work = deps
      .connect()
      .then((call) => call({ wipeData: deps.wipeData, forgetHosts: false }))
      .then((answer) => StepsSchema.parse(answer));
    // It can still fail after the time is over.
    work.catch(() => undefined);
    const result = await Promise.race([work, late]);
    if (result === 'late') print('prepare-removal: timed out');
    else {
      for (const { key, ok } of result.steps) print(`${key}: ${ok ? 'ok' : 'failed'}`);
      if (result.steps.every(({ ok }) => ok)) code = 0;
      wiped = result.steps.some(({ key, ok }) => key === 'data' && ok);
    }
  } catch {
    // The error can name a path or a host.
    print('prepare-removal: failed');
  } finally {
    cancel();
  }
  await deps.stop(STOP_MS).catch(() => undefined);
  if (wiped && !deps.finish()) {
    print('prepare-removal: the data folder could not be emptied');
    return 1;
  }
  return code;
}
