import { WORKER_LIMITS, WorkerSchema, type Worker } from '@koda/contracts/entities/workers';
import type { Db } from '../../db';
import { KodaError, toIso } from '../../kernel';
import type { RequestRow, WorkerRow } from './ports';

/** Reads of `workers` and `channel_requests` (L19 §2.2, §2.3). */

export const FINAL_SQL = "('finished', 'failed', 'cancelled')";
const FINAL: ReadonlySet<string> = new Set(['finished', 'failed', 'cancelled']);
export const isFinal = (worker: Pick<WorkerRow, 'state'>) => FINAL.has(worker.state);

type Reader = Pick<Db, 'conn'>;

export const workerOfRun = (db: Reader, runId: string) =>
  db.conn.prepare('select * from workers where run_id = ?').get(runId) as WorkerRow | undefined;

export function requireWorker(db: Reader, workerId: string): WorkerRow {
  const row = db.conn
    .prepare(
      `select w.* from workers w join conversations c on c.id = w.conversation_id
        where w.worker_id = ? and c.deleted_at is null`,
    )
    .get(workerId) as WorkerRow | undefined;
  if (!row) throw new KodaError('rpc.not_found');
  return row;
}

export const requestById = (db: Reader, id: string) =>
  db.conn.prepare('select * from channel_requests where id = ?').get(id) as RequestRow | undefined;

/** The request a run works for: its worker's, or the one its root run or follow-up answers. */
export function requestOfRun(
  db: Reader,
  run: { id: string; root_run_id: string },
): RequestRow | undefined {
  return db.conn
    .prepare(
      `select q.* from channel_requests q
        where q.id = coalesce(
          (select request_id from workers where run_id = @run),
          (select id from channel_requests where root_run_id = @run or followup_run_id = @run limit 1),
          (select id from channel_requests where root_run_id = @root limit 1),
          (select request_id from workers where run_id = @root))`,
    )
    .get({ run: run.id, root: run.root_run_id }) as RequestRow | undefined;
}

export const cut = (text: string, max: number): string => {
  if (text.length <= max) return text;
  const code = text.charCodeAt(max - 1);
  return text.slice(0, code >= 0xd800 && code <= 0xdbff ? max - 1 : max);
};

export function toWorker(row: WorkerRow & { queued_at: number }): Worker {
  return WorkerSchema.parse({
    workerId: row.worker_id,
    runId: row.run_id,
    ...(row.worker_conversation_id ? { workerConversationId: row.worker_conversation_id } : {}),
    name: cut(row.name, WORKER_LIMITS.nameMax),
    ...(row.agent_id ? { agentId: row.agent_id } : {}),
    state: row.state,
    ...(row.summary === null ? {} : { summary: row.summary }),
    at: toIso(row.ended_at ?? row.started_at ?? row.queued_at),
  });
}

/** The last agent message of a run with its text, or null when it wrote none. */
export function finalMessage(db: Reader, runId: string): { id: string; text: string } | null {
  return (
    (db.conn
      .prepare(
        `select m.id, coalesce((select group_concat(json_extract(b.value, '$.markdown'), char(10))
                   from json_each(m.blocks) b where json_extract(b.value, '$.type') = 'text'), '') as text
           from messages m
          where m.run_id = @run and m.author_kind = 'agent' and
            m.session_id = (select session_id from runs where id = @run) and m.status not in ('deleted', 'superseded')
            and exists (select 1 from json_each(m.blocks) b
                         where json_extract(b.value, '$.type') = 'text')
          order by m.ord desc limit 1`,
      )
      .get({ run: runId }) as { id: string; text: string } | undefined) ?? null
  );
}
