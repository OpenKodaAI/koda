import { prefetch, readQuery } from '@/services';
import type { Transcript } from '@/services';

/** Which agent answers a run (a Core id): `run.queued` does not say, `runs.get` does. */
export const runAgents = new Map<string, string>();

/** The runs asked about, with whether each was still in the queue then. */
const asked = new Map<string, boolean>();
const TERMINAL = new Set(['completed', 'failed', 'cancelled']);

/**
 * Looks up the agent of every open run of the transcript, then calls `done` so the screens can name
 * who is thinking. A run that was in the queue then is asked about again as it starts: a member of
 * the channel may have taken it over from the lead (L19 §5.1.1). A failed lookup is forgotten: the
 * next event tries again.
 */
export function trackRunAgents(runs: Transcript['runs'], done: () => void): void {
  for (const [id, run] of Object.entries(runs)) {
    const queued = run.state === 'queued';
    const before = asked.get(id);
    if (TERMINAL.has(run.state) || (queued && run.listening)) continue;
    if (before === undefined ? runAgents.has(id) : !before || queued) continue;
    asked.set(id, queued);
    void agentOf(id as `run_${string}`, run.listening === true || before === true).then(
      (agentId) => {
        if (asked.get(id) !== queued) return;
        runAgents.set(id, agentId);
        done();
      },
      () => asked.delete(id),
    );
  }
}

async function agentOf(id: `run_${string}`, fresh: boolean): Promise<string> {
  // Another part of the screen may have read the run while it was still the lead's.
  if (fresh) await prefetch('runs.get', { id });
  return (await readQuery('runs.get', { id })).agentId;
}

/** Test helper: forget every lookup. */
export function forgetRunAgents(): void {
  runAgents.clear();
  asked.clear();
}
