import { idSchema } from '@koda/contracts/schemas/ids';
import type { Compaction } from '@koda/contracts/entities/compaction';
import { publishEvent, type WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import type { CompactionDeps } from './deps';
import type { Session } from './session';
import { active, hasTools } from './session';
import { categoriesList } from '../tokens/snapshot-row';
import type { AssembledTurn } from '../ports';
import type { Prune } from './layout';

export interface Job {
  id: string;
  session: Session;
  trigger: Compaction['trigger'];
  stop: AbortController;
  focus?: string | undefined;
  runId?: string | undefined;
  before: number;
}
export function check(d: CompactionDeps, j: Job) {
  if (
    j.stop.signal.aborted ||
    d.killed() ||
    active(d, j.session.conversation_id) !== j.session.id ||
    hasTools(d, j.session.id)
  )
    throw new KodaError('context.cancelled');
}
export function begin(d: CompactionDeps, tx: WriteTx, j: Job) {
  tx.conn
    .prepare(
      "insert into compactions(id,session_id,run_id,trigger,strategy,tokens_before,focus,created_at) values(?,?,?,?,'summary',?,?,?)",
    )
    .run(j.id, j.session.id, j.runId ?? null, j.trigger, j.before, j.focus ?? null, d.clock.now());
  return d.engine.ctx.touch(tx, j.session.conversation_id);
}
function failed(d: CompactionDeps, tx: WriteTx, j: Job, errorCode: string, fellBackTo = 'none') {
  const { changes } = tx.conn
    .prepare(
      "update compactions set status='failed',error_code=?,finished_at=? where id=? and status='running'",
    )
    .run(errorCode, d.clock.now(), j.id);
  if (!changes) return;
  d.engine.ctx.log.append(tx, j.session.id, {
    type: 'context.compaction_failed',
    principal: 'system',
    payload: { compactionId: j.id, errorCode, fellBackTo },
  });
  d.engine.ctx.touch(tx, j.session.conversation_id);
}
export function fail(d: CompactionDeps, j: Job, code: string) {
  d.db.write((tx) => failed(d, tx, j, code));
}
export function owner(id: string) {
  return { kind: 'compaction_summary' as const, id };
}
export interface Result {
  strategy: Compaction['strategy'];
  after: number;
  categories?: AssembledTurn['categories'];
  prunes: Prune[];
  tainted: boolean;
  native?: Uint8Array;
  summary?: string;
  usageKey?: string;
  modelId?: string;
  through?: string;
  tail?: string;
  from?: string;
  start?: number;
  items?: string[];
}
export function sequence(tx: WriteTx, id: string, message: string | undefined, end: boolean) {
  if (!message) return null;
  const value = tx.conn
    .prepare(
      "select session_id,first_seq,last_seq from messages where id=? and branch='current' and status not in ('deleted','superseded')",
    )
    .get(message) as { session_id: string; first_seq: number; last_seq: number } | undefined;
  if (!value) throw new KodaError('context.cancelled');
  // An inherited message precedes every own event in the new session.
  return value.session_id === id ? (end ? value.last_seq : value.first_seq) : 0;
}
export function record(d: CompactionDeps, tx: WriteTx, j: Job, result: Result, blobId?: string) {
  // Automatic CLI compaction has already happened. It may arrive alongside an open CLI item.
  if (result.strategy !== 'runtime' || j.trigger !== 'auto') check(d, j);
  const { strategy, prunes } = result,
    s = j.session;
  const end = sequence(tx, s.id, result.through, true),
    tail = sequence(tx, s.id, result.tail, false);
  const start = result.start ?? sequence(tx, s.id, result.from, false);
  const data = JSON.stringify({
    from: result.from,
    through: result.through,
    tail: result.tail,
    start,
    end,
    items: result.items ?? [],
  });
  let id = j.id;
  if (strategy === 'truncate') {
    failed(d, tx, j, 'context.compaction_failed', 'truncate');
    id = d.ids.next('cmp');
    begin(d, tx, { ...j, id });
  }
  const boundary = strategy === 'native' ? null : end;
  const tainted = result.tainted || d.taint.state(s.id) === 'tainted';
  if (tainted) d.taint.raise(s.id, 'tainted', 'compaction', tx);
  const { changes } = tx.conn
    .prepare(
      `update compactions set status='applied',strategy=?,tokens_before=?,tokens_after=?,boundary_seq=?,tail_from_seq=?,reinjected=?,tainted=?,summary_blob=?,native_item_blob=?,native_provider=?,summariser_model_id=?,finished_at=? where id=? and status='running'`,
    )
    .run(
      strategy,
      j.before,
      result.after,
      boundary,
      tail,
      data,
      Number(tainted),
      result.summary ? blobId : null,
      result.native ? blobId : null,
      result.native ? s.model_id : null,
      result.modelId ?? null,
      d.clock.now(),
      id,
    );
  if (!changes) throw new KodaError('context.cancelled');
  if (result.usageKey)
    tx.conn
      .prepare(
        "update compactions set usage_event_id=(select id from usage_events where idempotency_key=? and session_id=? and purpose='compaction') where id=?",
      )
      .run(result.usageKey, s.id, id);
  if (boundary !== null)
    tx.conn.prepare('update sessions set compaction_boundary_seq=? where id=?').run(boundary, s.id);
  const save = tx.conn.prepare(
    'insert or ignore into context_prunes(session_id,kind,ref_id,compaction_id,tokens_freed) values(?,?,?,?,?)',
  );
  for (const p of prunes) save.run(s.id, p.kind, p.ref, id, p.tokens);
  const payload = {
    compactionId: idSchema('cmp').parse(id),
    trigger: j.trigger,
    strategy,
    boundarySeq: end ?? 0,
    tokensBefore: j.before,
    tokensAfter: result.after,
  };
  d.engine.ctx.log.append(tx, s.id, { type: 'context.compacted', principal: 'system', payload });
  publishEvent(d, tx, 'context.compacted', 'system', {
    ...payload,
    sessionId: idSchema('ses').parse(s.id),
  });
  tx.conn
    .prepare(
      `update context_snapshots set categories=?,used_tokens=?,source=?,updated_at=? where session_id=?`,
    )
    .run(
      JSON.stringify(categoriesList(result.categories ?? { messages: result.after })),
      result.after,
      strategy === 'runtime' ? 'runtime' : 'estimate',
      d.clock.now(),
      s.id,
    );
  d.engine.ctx.compactionNotice(tx, s.id, s.conversation_id, id, strategy);
  d.engine.ctx.touch(tx, s.conversation_id);
}
export async function apply(d: CompactionDeps, j: Job, result: Result) {
  check(d, j);
  const bytes = result.native ?? (result.summary ? Buffer.from(result.summary) : undefined);
  if (!bytes) {
    d.db.write((tx) => record(d, tx, j, result));
    return;
  }
  await d.blobs.put(bytes, owner(j.id), { bind: (tx, id) => record(d, tx, j, result, id) });
}
