import { setImmediate as yieldTurn } from 'node:timers/promises';
import * as z from 'zod';
import { KodaError } from '../kernel';
import { fold, type Row } from './rows';
import { revisionKey } from './revision-counter';
import type { MemoryDeps } from './ports';
import { table, type Connection } from './vector-tables';

export const eligible =
  "scope='agent' AND status='active' AND pinned=0 AND source='agent' AND tainted=0";
function nearest(conn: Connection, spaceId: string, agentId: string) {
  const name = table('memory', spaceId);
  const q = conn.prepare(`SELECT embedding FROM ${name} WHERE rowid=? AND agent_key=?`).pluck();
  const match = conn.prepare(`SELECT rowid seq,distance FROM ${name} WHERE embedding MATCH ? AND k=8
 AND agent_key=? AND rowid IN (SELECT value FROM json_each(?)) ORDER BY distance`);
  return (first: Row, others: Row[]) => {
    const vector = q.get(first.seq, agentId);
    if (!vector) return [];
    const hits = match.all(vector, agentId, JSON.stringify(others.map((r) => r.seq))) as {
      seq: number;
      distance: number;
    }[];
    const ids = new Set(hits.filter((h) => h.distance <= 0.15).map((h) => h.seq));
    return others.filter((r) => ids.has(r.seq));
  };
}

const maxCalls = 20;
const maxGroup = 8;
const item = z.tuple([z.int().positive(), z.int().nonnegative(), z.int().min(-1)]);
const pending = z.array(z.array(item).min(2).max(maxGroup)).max(maxCalls);
export type RetryGroups = z.infer<typeof pending>;
export const pendingKey = (agentId: string) => 'memory.pendingConsolidation.' + agentId;
export function pendingGroups(d: MemoryDeps, agentId: string): RetryGroups {
  const parsed = pending.safeParse(d.meta.get(pendingKey(agentId)) ?? []);
  if (!parsed.success) throw new KodaError('db.conflict');
  return parsed.data;
}

// AUTOINCREMENT prevents reuse after deletion. The revision distinguishes edits in the same tick.
export function snapshotGroup(d: MemoryDeps, rows: Row[]) {
  return rows.map((row) =>
    item.parse([row.seq, row.updated_at, d.meta.get(revisionKey(row.id)) ?? -1]),
  );
}

function retryGroups(
  d: MemoryDeps,
  rows: Row[],
  groups: RetryGroups,
  matches: (first: Row, others: Row[]) => Row[],
) {
  const bySeq = new Map(rows.map((row) => [row.seq, row]));
  const result: Row[][] = [];
  for (const group of groups) {
    const valid: Row[] = [];
    for (const [seq, updated, revision] of group) {
      const row = bySeq.get(seq);
      if (
        !row ||
        row.updated_at !== updated ||
        (d.meta.get(revisionKey(row.id)) ?? -1) !== revision
      )
        break;
      valid.push(row);
      bySeq.delete(seq);
    }
    const [first, ...others] = valid;
    if (first && valid.length === group.length && matches(first, others).length === others.length)
      result.push(valid);
  }
  return result;
}

export async function clusters(
  d: MemoryDeps,
  agentId: string,
  signal: AbortSignal,
  retry: RetryGroups = [],
) {
  const rows = d.db.conn
    .prepare(
      `SELECT * FROM memories WHERE agent_id=? AND ${eligible} ORDER BY updated_at DESC,seq DESC`,
    )
    .all(agentId) as Row[];
  const last = d.meta.get('memory.consolidated.' + agentId);
  if (
    !retry.length &&
    rows.filter((r) => typeof last !== 'number' || r.updated_at > last).length < 50
  )
    return [];
  const { active } = await d.embeddings.service.embeddingStatus(
    {},
    { principal: 'system', clientId: 'memory' },
  );
  const matches = active
    ? nearest(d.db.conn, active.id, agentId)
    : (first: Row, others: Row[]) => others.filter((r) => fold(r.title) === fold(first.title));
  if (retry.length) return retryGroups(d, rows, retry, matches);
  const remaining = new Set(rows);
  const groups: Row[][] = [];
  let i = 0;
  for (const row of remaining) {
    if (++i % 32 === 0) await yieldTurn();
    if (signal.aborted) break;
    remaining.delete(row);
    const candidates = matches(row, [...remaining]).slice(0, maxGroup - 1);
    if (candidates.length === 0) continue;
    candidates.forEach((r) => remaining.delete(r));
    groups.push([row, ...candidates]);
    if (groups.length >= maxCalls) break;
  }
  return groups;
}
