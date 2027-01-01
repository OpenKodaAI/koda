import { scopedTopic, toStoredTopic } from '@koda/contracts/topics';
import type { Principal } from '@koda/contracts/principal';
import { publishEvent, type WriteTx } from '../db';
import { KodaError } from '../kernel';
import { duplicate, hash, requireRow, validate, type Row } from './rows';
import type { MemoryDeps, Text } from './ports';
import type { Connection } from './vector-tables';
import { day } from './spaces';
import { keepRevision, nextRevision, revisionKey } from './revision-counter';

export function counts(conn: Connection, owner: string | null) {
  const result = { fact: 0, preference: 0, feedback: 0, project: 0, all: 0, pinned: 0, pending: 0 };
  const rows = conn
    .prepare(
      `SELECT kind,status,count(*) n,sum(pinned) pins FROM memories WHERE agent_id IS ?
 AND status!='rejected' GROUP BY kind,status`,
    )
    .all(owner) as { kind: Row['kind']; status: string; n: number; pins: number }[];
  for (const r of rows) {
    if (r.status === 'pending') result.pending += r.n;
    else {
      result[r.kind] += r.n;
      result.all += r.n;
      result.pinned += r.pins;
    }
  }
  return result;
}
export function capacity(conn: Connection, owner: string | null, pin: boolean) {
  const { all, pinned } = counts(conn, owner);
  if (all >= (owner ? 2000 : 500)) throw new KodaError('memory.limit_reached');
  if (pin && pinned >= 20) throw new KodaError('memory.pin_limit');
}
export function bytes(text: Text) {
  return Buffer.byteLength(text.title) + Buffer.byteLength(text.content);
}
export function account(d: MemoryDeps, tx: WriteTx, owner: string | null, n: number) {
  if (owner && n) d.quota.applyDelta(tx, owner, { memory: n });
}
export function invalidate(d: MemoryDeps, tx: WriteTx, owner: string | null) {
  const topic = toStoredTopic(scopedTopic('memory', owner ? 'agent:' + owner : 'workspace'));
  return d.feed.append(tx, [{ ...topic, op: 'invalidate' }]);
}
export function updated(d: MemoryDeps, tx: WriteTx, row: Row, by: Principal, reindex: boolean) {
  if (reindex) d.embeddings.changed(tx, 'memory', [row.seq]);
  publishEvent(d, tx, 'memory.updated', by, {
    memoryId: row.id,
    ...(row.agent_id ? { agentId: row.agent_id } : {}),
  });
  return invalidate(d, tx, row.agent_id);
}
interface NewNote extends Text {
  owner: string | null;
  source: Row['source'];
  pin: boolean;
  pending: boolean;
  tainted: boolean;
  reviewed?: boolean;
  author?: string;
  runId?: string;
  sessionId?: string;
  conversationId?: string;
  messageId?: string;
}
export function insert(d: MemoryDeps, tx: WriteTx, n: NewNote, by: Principal) {
  validate(d, n, !n.owner);
  const existing = duplicate(d, n.owner, n);
  if (existing) throw new KodaError('memory.duplicate', { params: { id: existing.id } });
  if (n.pending) {
    const pending = tx.conn
      .prepare(
        `SELECT count(*) FROM memories WHERE status='pending' AND coalesce(agent_id,author_agent_id)=?`,
      )
      .pluck()
      .get(n.owner ?? n.author ?? null);
    if (Number(pending) >= 50) throw new KodaError('memory.limit_reached');
  } else capacity(tx.conn, n.owner, n.pin);
  const now = d.clock.now(),
    id = d.ids.next('mem');
  tx.conn
    .prepare(
      `INSERT INTO memories(id,scope,agent_id,kind,title,content,source,pinned,status,content_hash,tainted,reviewed_at,author_agent_id,run_id,session_id,conversation_id,message_id,created_at,updated_at)
 VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      id,
      n.owner ? 'agent' : 'workspace',
      n.owner,
      n.kind,
      n.title,
      n.content,
      n.source,
      Number(n.pin && !n.pending),
      n.pending ? 'pending' : 'active',
      hash(n),
      Number(n.tainted),
      n.reviewed ? now : null,
      ...[n.author, n.runId, n.sessionId, n.conversationId, n.messageId].map((id) => id ?? null),
      now,
      now,
    );
  const row = requireRow(tx.conn, id);
  d.meta.set(tx, revisionKey(id), 0);
  account(d, tx, n.owner, bytes(n));
  if (!n.pending) d.embeddings.changed(tx, 'memory', [row.seq]);
  publishEvent(d, tx, 'memory.written', by, {
    memoryId: id,
    ...(row.agent_id ? { agentId: row.agent_id } : {}),
    scope: row.scope,
    source: row.source,
    status: row.status,
  });
  return { row, changeSeq: invalidate(d, tx, row.agent_id) };
}

export function prune(d: MemoryDeps, tx: WriteTx, r: Row) {
  const removed = tx.conn
    .prepare(
      `DELETE FROM memory_revisions WHERE memory_id=? AND (at<=? OR rev NOT IN
 (SELECT rev FROM memory_revisions WHERE memory_id=? ORDER BY rev DESC LIMIT 20)) RETURNING rev,title,content`,
    )
    .all(r.id, d.clock.now() - 30 * day, r.id) as (Text & { rev: number })[];
  if (removed.length)
    keepRevision(
      d,
      tx,
      r.id,
      removed.reduce((max, old) => Math.max(max, old.rev), 0),
    );
  for (const old of removed) account(d, tx, r.agent_id, -bytes(old));
}
export function revision(
  d: MemoryDeps,
  tx: WriteTx,
  row: Row,
  text: Text,
  by: 'user' | 'agent' | 'consolidation',
  runId?: string,
) {
  tx.conn
    .prepare(
      `INSERT INTO memory_revisions(memory_id,rev,title,content,kind,changed_by,run_id,at)
 VALUES(?,?,?,?,?,?,?,?)`,
    )
    .run(
      row.id,
      nextRevision(d, tx, row),
      text.title,
      text.content,
      text.kind,
      by,
      runId ?? null,
      d.clock.now(),
    );
  account(d, tx, row.agent_id, bytes(text));
  prune(d, tx, row);
}
export function replaceText(
  d: MemoryDeps,
  tx: WriteTx,
  row: Row,
  text: Text,
  changedBy: 'user' | 'agent' | 'consolidation',
  runId?: string,
) {
  validate(d, text, !row.agent_id);
  const old = duplicate(d, row.agent_id, text);
  if (old && old.id !== row.id) throw new KodaError('memory.duplicate', { params: { id: old.id } });
  revision(d, tx, row, row, changedBy, runId);
  account(d, tx, row.agent_id, bytes(text) - bytes(row));
  tx.conn
    .prepare('UPDATE memories SET kind=?,title=?,content=?,content_hash=?,updated_at=? WHERE id=?')
    .run(text.kind, text.title, text.content, hash(text), d.clock.now(), row.id);
}
export function erase(
  d: MemoryDeps,
  tx: WriteTx,
  rows: Row[],
  principal: Principal,
  by: 'agent' | 'user' | 'system',
) {
  d.embeddings.remove(
    tx,
    'memory',
    rows.map((r) => r.seq),
  );
  let seq = d.feed.head();
  const owners = new Set<string | null>();
  const read = tx.conn.prepare('SELECT title,content FROM memory_revisions WHERE memory_id=?');
  const del = tx.conn.prepare('DELETE FROM memories WHERE id=?');
  const forget = tx.conn.prepare('DELETE FROM kernel_meta WHERE key=?');
  for (const r of rows) {
    const old = read.all(r.id) as Text[];
    if (!del.run(r.id).changes) continue;
    forget.run(revisionKey(r.id));
    if (r.status === 'pending' && r.approval_id) d.approvals.supersedeProposal(tx, r.approval_id);
    account(d, tx, r.agent_id, -old.reduce((sum, x) => sum + bytes(x), bytes(r)));
    owners.add(r.agent_id);
  }
  for (const owner of owners) seq = invalidate(d, tx, owner);
  for (let i = 0; i < rows.length; i += 200)
    publishEvent(d, tx, 'memory.deleted', principal, {
      ids: rows.slice(i, i + 200).map((r) => r.id),
      by,
    });
  return seq;
}
export function clearAgent(d: MemoryDeps, tx: WriteTx, agentId: string, by: Principal) {
  const rows = tx.conn.prepare('SELECT * FROM memories WHERE agent_id=?').all(agentId) as Row[];
  const seq = erase(d, tx, rows, by, by === 'system' ? 'system' : 'user');
  const id = rows[0]?.agent_id;
  if (id) publishEvent(d, tx, 'memory.cleared', by, { agentId: id, count: rows.length });
  return {
    value: { deleted: rows.length },
    changeSeq: rows.length ? seq : invalidate(d, tx, agentId),
  };
}
export function settle(
  d: MemoryDeps,
  tx: WriteTx,
  row: Row,
  allow: boolean,
  pin: boolean,
  by: Principal,
) {
  if (row.status !== 'pending') throw new KodaError('memory.not_found');
  if (allow) capacity(tx.conn, row.agent_id, pin);
  const now = d.clock.now();
  tx.conn
    .prepare(`UPDATE memories SET status=?,pinned=?,reviewed_at=?,updated_at=? WHERE id=?`)
    .run(allow ? 'active' : 'rejected', Number(allow && pin), allow ? now : null, now, row.id);
  return updated(d, tx, { ...row, status: allow ? 'active' : 'rejected' }, by, allow);
}
