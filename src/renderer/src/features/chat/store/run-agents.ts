import { readQuery } from '@/services';
import type { Transcript } from '@/services';

/** Which agent answers a run (a Core id): `run.queued` does not say, `runs.get` does. */
export const runAgents = new Map<string, string>();

const asked = new Set<string>();
const TERMINAL = new Set(['completed', 'failed', 'cancelled']);

/**
 * Looks up the agent of every open run of the transcript once, then calls `done` so the screens
 * can name who is thinking. A failed lookup is forgotten: the next event tries again.
 */
export function trackRunAgents(runs: Transcript['runs'], done: () => void): void {
  for (const [id, run] of Object.entries(runs)) {
    if (TERMINAL.has(run.state) || runAgents.has(id) || asked.has(id)) continue;
    asked.add(id);
    void readQuery('runs.get', { id: id as `run_${string}` }).then(
      (view) => {
        runAgents.set(id, view.agentId);
        done();
      },
      () => asked.delete(id),
    );
  }
}

/** Test helper: forget every lookup. */
export function forgetRunAgents(): void {
  runAgents.clear();
  asked.clear();
}
