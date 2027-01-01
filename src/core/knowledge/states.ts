import { clearConsent, forced, rememberMode, rememberPause, type ReadingMode } from './consent';
import { publishEvent, type WriteTx } from '../db';
import { isOffline, KodaError } from '../kernel';
import type { JobContext } from '../storage';
import type { KnowledgeDeps } from './ports';
import { invalidate, type Item } from './records';
import type { Fetch } from './fetch';
import type { Plan } from './plan';
import { clearCheckpoints, Pause, type Task } from './media';
export const payload = (i: Item) => ({ itemId: i.id, agentId: i.agent_id });
const key = (id: string) => 'knowledge:' + id;
function dropJob(d: KnowledgeDeps, tx: WriteTx, itemId: string) {
  const id = key(itemId);
  if (tx.conn.prepare('DELETE FROM sync_jobs WHERE id=?').run(id).changes)
    publishEvent(d, tx, 'sync_job.changed', 'system', { id });
}
/** Rows that earlier versions kept for uploads that are done (R4669). */
export function dropUploadJobs(d: KnowledgeDeps) {
  d.db.write((tx) => {
    const done = tx.conn
      .prepare(
        `SELECT i.id FROM knowledge_items i JOIN sync_jobs s ON s.id='knowledge:'||i.id
          WHERE i.origin='upload' AND i.status NOT IN ('queued','indexing','syncing')`,
      )
      .pluck()
      .all() as string[];
    for (const id of done) dropJob(d, tx, id);
  });
}
function sync(
  d: KnowledgeDeps,
  tx: WriteTx,
  i: Item,
  state: 'running' | 'idle' | 'failing',
  due: number | null,
  error?: KodaError | 'knowledge.budget_paused',
) {
  const id = key(i.id);
  if (i.origin === 'upload' && state !== 'running') {
    // Nothing reads an upload again, so its job ends with the work. The item tells how it ended.
    dropJob(d, tx, i.id);
    invalidate(d, tx, i.agent_id);
    return;
  }
  const now = d.clock.now();
  const failure = error instanceof KodaError ? error : undefined;
  tx.conn
    .prepare(
      `INSERT INTO sync_jobs(id,kind,target_id,state,next_due_at,last_error,last_started_at,last_success_at,network_error)
 VALUES(?,'knowledge',?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state,next_due_at=excluded.next_due_at,last_error=excluded.last_error,
 last_started_at=coalesce(excluded.last_started_at,last_started_at),last_success_at=coalesce(excluded.last_success_at,last_success_at),network_error=excluded.network_error`,
    )
    .run(
      id,
      i.id,
      state,
      due,
      failure?.code ?? error ?? null,
      state === 'running' ? now : null,
      state === 'idle' && !error ? now : null,
      Number(failure !== undefined && isOffline(failure)),
    );
  publishEvent(d, tx, 'sync_job.changed', 'system', { id });
  invalidate(d, tx, i.agent_id);
}
export function enqueue(
  d: KnowledgeDeps,
  tx: WriteTx,
  i: Item,
  mode: ReadingMode | 'resume' = false,
) {
  const force = mode === 'resume' ? forced(d, i.id) : mode;
  if (mode !== 'resume') clearConsent(tx.conn, i.id);
  rememberMode(d, tx, i.id, force);
  const syncing = i.last_synced_at !== null;
  tx.conn
    .prepare(
      `UPDATE knowledge_items SET status=?,progress=0,stage='fetching',next_sync_at=null,error_code=null,paused_reason=null,
 warning_codes=CASE WHEN status='paused' THEN null ELSE warning_codes END,estimated_tokens=null,estimated_cost_micro=null,updated_at=? WHERE id=?`,
    )
    .run(syncing ? 'syncing' : 'queued', d.clock.now(), i.id);
  const result = d.jobs.enqueue(
    {
      kind: syncing ? 'knowledge.sync' : 'knowledge.ingest',
      maxAttempts: 5,
      dedupKey: key(i.id),
      payload: {
        itemId: i.id,
        force: Boolean(force),
        ...(typeof force === 'string' ? { reader: force } : {}),
      },
    },
    tx,
  );
  if (result.deduped) throw new KodaError('knowledge.busy');
  const id = key(i.id);
  tx.conn
    .prepare(
      "INSERT INTO sync_jobs(id,kind,target_id,state,next_due_at) VALUES(?,'knowledge',?,'idle',?) ON CONFLICT(id) DO UPDATE SET state='idle',next_due_at=excluded.next_due_at",
    )
    .run(id, i.id, d.clock.now());
  publishEvent(d, tx, 'sync_job.changed', 'system', { id });
  tx.afterCommit(() => d.runner.poke());
}
export function progress(d: KnowledgeDeps, i: Item, ctx: JobContext) {
  let last = -Infinity;
  return (phase: NonNullable<Item['stage']>, done: number) => {
    const now = d.clock.now();
    if (now - last < 500) return;
    last = now;
    ctx.setProgress({ done, total: 100, phase });
    d.db.write((tx) => {
      tx.conn
        .prepare('UPDATE knowledge_items SET status=?,stage=?,progress=?,updated_at=? WHERE id=?')
        .run(i.last_synced_at === null ? 'indexing' : 'syncing', phase, done / 100, now, i.id);
      sync(d, tx, i, 'running', null);
    });
  };
}
function next(d: KnowledgeDeps, i: Item) {
  return i.origin === 'upload' ? null : d.clock.now() + 86400000 + Math.floor(d.random() * 3600000);
}
export function success(task: Task, tx: WriteTx, source: Fetch, plan?: Plan) {
  const { d, i, warnings } = task;
  const due = next(d, i),
    now = d.clock.now();
  const { docs, skipped, chunks } = plan ?? {
    docs: i.doc_count,
    skipped: i.skipped_count,
    chunks: 0,
  };
  if (!source.unchanged && !chunks && (i.last_synced_at === null || docs > 0))
    throw new KodaError('knowledge.empty');
  tx.conn
    .prepare(
      `UPDATE knowledge_items SET status='indexed',stage=NULL,progress=1,error_code=NULL,doc_count=?,skipped_count=?,warning_codes=?,etag=?,last_modified=?,
 sync_cursor=?,last_synced_at=?,updated_at=?,next_sync_at=? WHERE id=?`,
    )
    .run(
      docs,
      skipped,
      source.unchanged ? i.warning_codes : JSON.stringify([...warnings]),
      source.unchanged ? i.etag : (source.etag ?? null),
      source.unchanged ? i.last_modified : (source.lastModified ?? null),
      source.cursor ?? i.sync_cursor,
      now,
      now,
      due,
      i.id,
    );
  clearCheckpoints(d, i.id);
  clearConsent(tx.conn, i.id);
  sync(d, tx, i, 'idle', due);
  if (i.last_synced_at === null)
    publishEvent(d, tx, 'knowledge.indexed', 'system', {
      ...payload(i),
      docCount: docs,
      chunkCount: chunks,
    });
  else
    publishEvent(d, tx, 'knowledge.synced', 'system', {
      ...payload(i),
      added: plan?.added ?? 0,
      changed: plan ? plan.changed.length - plan.added : 0,
      removed: plan?.expired.length ?? 0,
    });
}
export function fail(d: KnowledgeDeps, tx: WriteTx, i: Item, error: KodaError | Pause) {
  if (error instanceof Pause) {
    const { reason, tokens, costMicro } = error.estimate;
    rememberPause(d, tx, i.id, error.estimate, error.remainder);
    tx.conn
      .prepare(
        "UPDATE knowledge_items SET status='paused',stage=null,paused_reason=?,estimated_tokens=?,estimated_cost_micro=?,warning_codes=?,next_sync_at=null,updated_at=? WHERE id=?",
      )
      .run(reason, tokens, costMicro, JSON.stringify([error.warning]), d.clock.now(), i.id);
    sync(d, tx, i, 'idle', null, 'knowledge.budget_paused');
    publishEvent(d, tx, 'knowledge.budget_paused', 'system', { ...payload(i), reason });
    return;
  }
  clearConsent(tx.conn, i.id);
  const keep = i.last_synced_at !== null && error.code !== 'integrations.account_expired';
  const due = keep ? next(d, i) : null;
  tx.conn
    .prepare(
      'UPDATE knowledge_items SET status=?,stage=null,error_code=?,warning_codes=?,next_sync_at=?,updated_at=? WHERE id=?',
    )
    .run(
      keep ? 'indexed' : 'failed',
      keep ? null : error.code,
      keep ? JSON.stringify(['knowledge.sync_failed']) : null,
      due,
      d.clock.now(),
      i.id,
    );
  sync(d, tx, i, 'failing', due, error);
  publishEvent(d, tx, 'knowledge.index_failed', 'system', { ...payload(i), code: error.code });
}
export function detach(d: KnowledgeDeps, tx: WriteTx, i: Item) {
  const id = key(i.id);
  dropJob(d, tx, i.id);
  const job = tx.conn
    .prepare("SELECT id FROM jobs WHERE dedup_key=? AND status='queued'")
    .pluck()
    .get(id) as string | undefined;
  if (job) tx.afterCommit(() => d.jobs.cancel(job));
  invalidate(d, tx, i.agent_id);
}
