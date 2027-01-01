import type { ArtifactCatalog } from './catalog';
import { runRoot } from './paths';
import type { ArtifactDeps, ArtifactRun, ArtifactScan } from './ports';

type Scan = (
  agentId: string,
  run: ArtifactRun,
  others: readonly ArtifactRun[],
) => Promise<ArtifactScan>;
interface Batch {
  held: number;
  byRoot: Map<string, ArtifactRun[]>;
  deferred: boolean;
}

// A passive scan must not claim a new file while CommandFiles withholds it for review.
// Overlapping processes settle together without making either turn wait for another process.
export function cliTurns(
  deps: ArtifactDeps,
  app: ArtifactCatalog,
  scan: Scan,
  background: (id: string) => void,
) {
  const active = new Map<string, Batch>();
  function begin(agentId: string, output: string) {
    const key = 'cli-scan:' + agentId;
    return deps.mutex.run(key, async () => {
      const batch: Batch = active.get(agentId) ?? { held: 0, byRoot: new Map(), deferred: false };
      active.set(agentId, batch);
      // Drain scans already queued before the first protected inventory.
      if (!batch.held) await app.lock(agentId, async () => {});
      batch.held++;
      let done: Promise<void> | undefined;
      return (run?: ArtifactRun) =>
        (done ??= deps.mutex.run(key, () => finish(agentId, output, batch, run)));
    });
  }
  async function finish(id: string, output: string, batch: Batch, run?: ArtifactRun) {
    if (run?.runId && run.changedPaths) {
      const scope = runRoot(output, run);
      const observations = batch.byRoot.get(scope) ?? [];
      observations.push(run);
      batch.byRoot.set(scope, observations);
    }
    if (--batch.held) return;
    try {
      const groups = [...batch.byRoot].sort(([a], [b]) => b.length - a.length);
      for (const [root, [first, ...others]] of groups) {
        const current = deps.agents.output(id);
        if (first && current && runRoot(current, first) === root) await scan(id, first, others);
      }
    } finally {
      active.delete(id);
      if (batch.deferred) background(id);
    }
  }
  function defer(id: string) {
    const batch = active.get(id);
    if (!batch) return false;
    batch.deferred = true;
    return true;
  }
  return { begin, defer };
}
