import * as z from 'zod';
import {
  MemoryTextSchema,
  MemoryScopeSchema,
  MemoryIdSchema,
} from '@koda/contracts/entities/memory';
import type { WriteTx } from '../db';
import { KodaError } from '../kernel';
import { WriteCall, charge, runFacts, type Call, type Facts } from './run';
import type { MemoryDeps, Text } from './ports';
import { erase, insert, replaceText, updated } from './mutations';
import { duplicate, lookup, requireRow, validate, type Row } from './rows';
import { digest } from './inference';
import { propose } from './proposals';

export const Remember = MemoryTextSchema.extend({
  scope: MemoryScopeSchema.default('agent'),
  pin: z.boolean().default(false),
});
export const Forget = z.strictObject({ memory_id: MemoryIdSchema });
const Result = z.strictObject({
  memory_id: MemoryIdSchema,
  status: z.enum(['saved', 'updated', 'pending_approval', 'duplicate', 'deleted']),
  approvalId: z.string().optional(),
});
const Receipt = z.strictObject({ hash: z.string(), result: Result });
type Result = z.output<typeof Result>;

function ask(run: Facts, call: Call) {
  return !!call.askReasons || run.tainted || run.exposed || run.external;
}
function canUpdate(r: Row, run: Facts, text: Text) {
  return (
    r.agent_id === run.agentId &&
    r.kind === text.kind &&
    r.status === 'active' &&
    r.source === 'agent' &&
    !r.pinned &&
    !r.tainted
  );
}
function check(d: MemoryDeps, call: Call) {
  call.signal?.throwIfAborted();
  const run = runFacts(d, call.runId, call.recorded);
  if (!run.owner.memory_enabled || run.mode === 'plan' || call.recorded?.mode === 'plan')
    throw new KodaError('rpc.forbidden');
  return run;
}
function receipt(d: MemoryDeps, call: Call, input: unknown) {
  const key = 'memory.receipt.' + digest([call.runId, call.callId]);
  // A run on a host asks again after a cut, and by then more may be known about it (L24b §5.19).
  const hash = call.recorded
    ? digest([JSON.stringify(input)])
    : digest([
        JSON.stringify(input),
        call.messageId,
        JSON.stringify(null),
        ...(call.askReasons ? [JSON.stringify(call.askReasons)] : []),
      ]);
  function prior() {
    const raw = d.meta.get(key);
    if (raw === undefined) return;
    const parsed = Receipt.safeParse(raw);
    if (!parsed.success || parsed.data.hash !== hash) throw new KodaError('idempotency.conflict');
    return parsed.data.result;
  }
  function commit(write: (tx: WriteTx, run: Facts) => Result) {
    return d.db.write((tx) => {
      const existing = prior();
      if (existing) return existing;
      const run = check(d, call);
      charge(d, tx, run);
      const result = write(tx, run);
      d.meta.set(tx, key, {
        hash,
        result: {
          memory_id: result.memory_id,
          status: result.status,
          ...(result.approvalId ? { approvalId: result.approvalId } : {}),
        },
      });
      return result;
    });
  }
  return { prior, commit };
}
async function nearest(d: MemoryDeps, run: Facts, text: Text, call: Call) {
  const head = d.feed.head();
  const hits = await d.embeddings.retrieve({
    agentId: run.agentId,
    corpus: 'memory',
    mode: 'search',
    requireVector: true,
    kind: text.kind,
    query: text.title + '\n' + text.content,
    limit: 100,
    ...(call.signal ? { signal: call.signal } : {}),
  });
  const match = hits.find((h) => h.vectorRank === 1 && (h.cosine ?? 0) >= 0.92);
  if (!match) return;
  // A worker result may refer to text that changed during inference.
  const feed = d.feed.read(head);
  if (
    feed.type === 'resync' ||
    feed.cursor < d.feed.head() ||
    feed.items.some(
      (item) =>
        item.topic === 'memory' && (!item.entityId || item.entityId === 'agent:' + run.agentId),
    )
  )
    return;
  return d.db.conn.prepare('SELECT * FROM memories WHERE seq=?').get(match.seq) as Row | undefined;
}
function save(
  d: MemoryDeps,
  tx: WriteTx,
  call: Call,
  run: Facts,
  n: z.output<typeof Remember>,
  near?: Row,
): Result {
  const owner = n.scope === 'workspace' ? null : run.agentId;
  const principal = `agent:${run.agentId}` as const;
  const old = duplicate(d, owner, n, true);
  if (old) {
    if (n.pin && !old.pinned && old.status === 'active') {
      const approvalId = propose(d, tx, run, call, old, 'pin', true);
      return { memory_id: old.id, status: 'pending_approval', approvalId };
    }
    if (old.status !== 'rejected') {
      tx.conn.prepare('UPDATE memories SET updated_at=? WHERE id=?').run(d.clock.now(), old.id);
      updated(d, tx, old, principal, false);
    }
    return { memory_id: old.id, status: 'duplicate' };
  }
  const pending = ask(run, call) || !owner || n.pin;
  const provenance = {
    author: run.agentId,
    runId: call.runId,
    sessionId: run.sessionId,
    conversationId: run.conversationId,
    messageId: call.messageId,
  };
  const current = near ? lookup(tx.conn, near.id) : null;
  if (
    !pending &&
    near &&
    current &&
    current.content_hash === near.content_hash &&
    current.updated_at === near.updated_at &&
    canUpdate(current, run, n)
  ) {
    replaceText(d, tx, near, n, 'agent', call.runId);
    tx.conn
      .prepare(
        `UPDATE memories SET author_agent_id=?,run_id=?,session_id=?,conversation_id=?,message_id=?,approval_id=NULL,reviewed_at=NULL WHERE id=?`,
      )
      .run(run.agentId, call.runId, run.sessionId, run.conversationId, call.messageId, near.id);
    updated(d, tx, near, principal, true);
    d.appendBlock(tx, {
      messageId: call.messageId,
      memoryId: near.id,
      text: n.title,
      status: 'updated',
    });
    return { memory_id: near.id, status: 'updated' };
  }
  const { row } = insert(
    d,
    tx,
    { ...n, ...provenance, owner, source: 'agent', tainted: run.tainted, pin: false, pending },
    principal,
  );
  if (pending) {
    const approvalId = propose(d, tx, run, call, row, 'save', n.pin);
    return { memory_id: row.id, status: 'pending_approval', approvalId };
  }
  d.appendBlock(tx, {
    messageId: call.messageId,
    memoryId: row.id,
    text: n.title,
    status: 'saved',
  });
  return { memory_id: row.id, status: 'saved' };
}
export function agentWrites(d: MemoryDeps) {
  return {
    async remember(input: unknown, ctx: Call) {
      const call = WriteCall.parse(ctx);
      const parsed = Remember.safeParse(input);
      if (!parsed.success) throw new KodaError('memory.invalid');
      const n = parsed.data;
      if (n.scope === 'workspace' && n.kind !== 'preference') n.kind = 'fact';
      validate(d, n, n.scope === 'workspace');
      const ticket = receipt(d, call, n);
      const result = ticket.prior();
      if (result) return result;
      const run = check(d, call);
      charge(d, null, run);
      const lookup =
        n.scope === 'agent' && !n.pin && !ask(run, call) && !duplicate(d, run.agentId, n, true);
      const near = lookup ? await nearest(d, run, n, call) : undefined;
      return ticket.commit((tx, current) => save(d, tx, call, current, n, near));
    },
    async forget(input: unknown, ctx: Call) {
      const call = WriteCall.parse(ctx);
      const target = Forget.parse(input);
      return receipt(d, call, target).commit((tx, run) => {
        const r = requireRow(tx.conn, target.memory_id);
        if (r.status !== 'active' || (r.agent_id && r.agent_id !== run.agentId))
          throw new KodaError('memory.not_found');
        if (ask(run, call) || run.unattended || r.source !== 'agent' || !r.agent_id || r.pinned) {
          const approvalId = propose(d, tx, run, call, r, 'delete');
          return { memory_id: r.id, status: 'pending_approval', approvalId };
        }
        erase(d, tx, [r], `agent:${run.agentId}`, 'agent');
        return { memory_id: r.id, status: 'deleted' };
      });
    },
  };
}
