import type { Clock } from '../../kernel';
import type { DriverHandle } from './ports';
import type { Rehydration } from './rehydrate';

/**
 * The run half of L01 §5.5's drain (quit, update, OS shutdown): no run is dispatched any more,
 * every run in flight is interrupted with reason `shutdown` (L06 row 32; its calls are cut, so a
 * started call in the remote-effect set becomes `unknown` and a process-set call `cancelled`
 * with `tool.terminated`, L08 §4.1), and the Core waits until they have checkpointed or `budgetMs`
 * (the deadline minus 3 s) has passed. Runs still in flight at the budget stay `interrupted`
 * from the transition already written; their calls are recovered at the next boot (§6.1 step 4).
 */
export async function drainRuns(
  deps: { clock: Clock; driver: DriverHandle; rehydration: Rehydration },
  budgetMs: number,
): Promise<void> {
  const settled = Promise.allSettled([deps.rehydration.drain(), deps.driver.quit()]);
  let cancel: (() => void) | undefined;
  const budget = new Promise<void>((resolve) => {
    cancel = deps.clock.setTimer(Math.max(0, budgetMs), resolve);
  });
  try {
    await Promise.race([settled, budget]);
  } finally {
    cancel?.();
  }
}
