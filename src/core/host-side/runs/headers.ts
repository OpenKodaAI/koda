import type { RunHeader } from '@koda/contracts/link/hostlink-runs';
import { RunHeaderSchema } from '@koda/contracts/link/hostlink-runs';
import type { Db, WriteTx } from '../../db';
import { openForDesktop } from './rows';

/**
 * The one list in which a desktop learns of the runs here (L24b §4.6, §5.16). A run gets its number
 * in the transaction that writes it, so no run exists without a header.
 */

interface Row {
  runSeq: number;
  runId: string;
  rootRunId: string;
  parentRunId: string | null;
  kind: string;
  agentId: string;
  hostSessionId: string;
  state: string;
  installId: string | null;
  occurrenceKey: string | null;
  instructionSource: string | null;
  createdAt: number;
  endedAt: number | null;
}

export function createHeaders(db: Db, now: () => number) {
  const page = db.conn.prepare(
    `select l.run_seq as runSeq, l.run_id as runId, r.root_run_id as rootRunId,
       r.parent_run_id as parentRunId, l.kind, r.agent_id as agentId, l.session_id as hostSessionId,
       r.status as state, l.install_id as installId, l.occurrence_key as occurrenceKey,
       iif(l.kind = 'autonomous', r.instruction_source, null) as instructionSource,
       l.created_at as createdAt, r.ended_at as endedAt
       from link_runs l join runs r on r.id = l.run_id
      where l.run_seq > ? order by l.run_seq limit ?`,
  );
  const head = db.conn.prepare('select coalesce(max(run_seq), 0) from link_runs').pluck();

  return {
    head: () => head.get() as number,
    after({ after, limit }: { after: number; limit: number }): {
      runs: RunHeader[];
      more: boolean;
    } {
      const rows = page.all(after, limit + 1) as Row[];
      const runs = rows
        .slice(0, limit)
        .map((row) =>
          RunHeaderSchema.parse(
            Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null)),
          ),
        );
      return { runs, more: rows.length > limit };
    },
    /** Every run of this Core, whoever started it. */
    write(tx: WriteTx, runId: string): void {
      const run = tx.conn
        .prepare('select session_id, parent_run_id, trigger from runs where id = ?')
        .get(runId) as { session_id: string; parent_run_id: string | null; trigger: string };
      const worker = run.trigger === 'task' || run.trigger === 'delegate';
      const kind = run.parent_run_id === null ? 'root' : worker ? 'worker' : 'sub';
      tx.conn
        .prepare('insert into link_runs (run_id, session_id, kind, created_at) values (?, ?, ?, ?)')
        .run(runId, run.session_id, kind, now());
      openForDesktop(tx, run.session_id);
    },
  };
}
export type Headers = ReturnType<typeof createHeaders>;
