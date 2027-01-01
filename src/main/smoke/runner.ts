import type { MainClock } from '../crash-history';
import type { SmokeStep } from './report';

/** L29 §5.7: the whole run. The rest is for the end of the Core and of the processes. */
export const SMOKE_LIMIT_MS = 60_000;
export const STEPS_LIMIT_MS = 50_000;

export interface Step {
  name: string;
  /** Resolves with a word about what it saw, or with the steps that it stands for. */
  run(): Promise<string | SmokeStep[]>;
}

const reasonOf = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).slice(0, 1_000);

/**
 * Runs the steps one after the other. A step that fails does not keep the next one from running, so
 * one report names everything that is wrong. When the time is over, the step that hangs has the
 * blame and the others say that they did not run.
 */
export async function runSteps(clock: MainClock, steps: readonly Step[]): Promise<SmokeStep[]> {
  const started = clock.monotonic();
  const done: SmokeStep[] = [];
  for (const { name, run } of steps) {
    const from = clock.monotonic();
    const ms = () => clock.monotonic() - from;
    const left = STEPS_LIMIT_MS - (from - started);
    if (left <= 0) {
      done.push({ name, ok: false, ms: 0, error: 'not run: the time was over' });
      continue;
    }
    let cancel = () => {};
    const late = new Promise<never>((_, reject) => {
      cancel = clock.setTimer(left, () => reject(new Error('no answer in time')));
    });
    try {
      const saw = await Promise.race([run(), late]);
      if (typeof saw === 'string') done.push({ name, ok: true, ms: ms(), saw });
      else done.push(...saw);
    } catch (error) {
      done.push({ name, ok: false, ms: ms(), error: reasonOf(error) });
    } finally {
      cancel();
    }
  }
  return done;
}
