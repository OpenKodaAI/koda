import { Readable } from 'node:stream';
import type { ReportServices } from '@koda/contracts/rpc/connection-service';
import type { AgentDirectory } from '../../agents';
import type { WriteTx } from '../../db';
import type { BudgetsService } from '../../guardrails';
import type { Providers } from '../../providers';
import type { Storage } from '../../storage';
import { createReports, type ReportsDeps } from '../../usage';
import { createNameSource } from './m8-names';
import { createSessionFacts, createStepFacts } from './m8-session-facts';
import type { UsageUpkeep } from './m8-usage';
import type { Kernel } from './types';

/** `reports.*` and the M8 half of `usage.*` (L21 §3) over the other modules. */

/** A window saves its file at once. The stored copy only has to outlive that. */
const KEEP_EXPORT_MS = 60 * 60_000;
const OWNER = 'usage-report:';

function exportStore(k: Kernel, blobs: Storage['blobs']) {
  const stored = k.db.conn.prepare(
    `select blob_id as blobId, owner_id as id from blob_refs
      where owner_kind = 'export' and owner_id glob '${OWNER}*' and created_at <= ?`,
  );
  function drop(tx: WriteTx, until: number): void {
    for (const { blobId, id } of stored.all(until) as { blobId: string; id: string }[])
      blobs.removeRef(tx, blobId, { kind: 'export', id });
  }
  const save: ReportsDeps['saveExport'] = async (text) => {
    const { id: blobId } = await blobs.put(
      Readable.from(text, { objectMode: false }),
      { kind: 'export', id: `${OWNER}${k.ids.ulid()}` },
      { mime: 'text/csv', bind: (tx) => drop(tx, k.clock.now() - KEEP_EXPORT_MS) },
    );
    return { blobId, changeSeq: k.feed.head() };
  };
  return { save, clear: () => k.db.write((tx) => drop(tx, k.clock.now())) };
}

export function buildReports(
  k: Kernel,
  deps: {
    storage: Pick<Storage, 'blobs'>;
    providers: Pick<Providers, 'plans' | 'directory'>;
    agents: Pick<AgentDirectory, 'tombstone'>;
    budgets: Pick<BudgetsService, 'list'>;
    upkeep: Pick<UsageUpkeep, 'lifecycle' | 'alerts'>;
  },
): { services: ReportServices; start(): void } {
  const { lifecycle, alerts } = deps.upkeep;
  const files = exportStore(k, deps.storage.blobs);
  const reports = createReports({
    readers: k.readers,
    clock: k.clock,
    plans: deps.providers.plans,
    names: createNameSource({
      db: k.db,
      agents: deps.agents,
      providers: deps.providers.directory,
    }),
    sessions: createSessionFacts(k.db),
    steps: createStepFacts(k.db),
    budget() {
      const month = deps.budgets.list({}).find((b) => b.scope === 'workspace-month');
      return {
        limitMicro: month?.enabled ? month.limitMicroUsd : null,
        basis: month?.basis ?? 'billable',
      };
    },
    bounds: () => lifecycle.bounds(),
    saveExport: files.save,
  });
  return {
    services: {
      reports: {
        usage: (filter, { signal }) => reports.usage(filter, signal),
        series: (query, { signal }) => reports.series(query, signal),
        sessions: (query, { signal }) => reports.sessions(query, signal),
        sessionSteps: ({ sessionId }, { signal }) => reports.sessionSteps(sessionId, signal),
        limits: () => alerts.limits(),
        export: (filter, { signal }) => reports.export(filter, signal),
      },
      usage: {
        agentStats: ({ agentId }, { signal }) => reports.agentStats(agentId, signal),
        costOf: (subject, { signal }) => reports.costOf(subject, signal),
        setAlertRule: (input) => alerts.setRule(input),
      },
    },
    /** A file that was stored before a restart has no window that waits for it. */
    start: files.clear,
  };
}
