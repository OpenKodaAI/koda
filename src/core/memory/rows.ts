import type { ContextService } from '@koda/contracts/rpc/context-service';
import { createHash } from 'node:crypto';
import * as z from 'zod';
import {
  MemoryEntrySchema,
  MemoryRevisionSchema,
  MemoryTextSchema,
  type MemoryEntry,
} from '@koda/contracts/entities/memory';
import { KodaError, toIso } from '../kernel';
import type { MemoryDeps, Text } from './ports';
import type { Connection } from './vector-tables';
import { ftsExpression } from './stopwords';
import { day } from './spaces';

export interface Row extends Text {
  id: MemoryEntry['id'];
  seq: number;
  scope: MemoryEntry['scope'];
  agent_id: NonNullable<MemoryEntry['agentId']> | null;
  source: MemoryEntry['source'];
  status: MemoryEntry['status'];
  tainted: number;
  pinned: number;
  updated_at: number;
  created_at: number;
  use_count: number;
  content_hash: string;
  reviewed_at: number | null;
  author_agent_id: string | null;
  run_id: string | null;
  session_id: string | null;
  conversation_id: string | null;
  message_id: string | null;
  approval_id: string | null;
}
export interface Agent {
  name: string;
  model_id: string | null;
  provider_id: string | null;
  memory_enabled: number;
  external_memory: 'off' | 'pinned' | 'pinned-and-recall';
}
export function agent(conn: Connection, id: string) {
  const found = conn
    .prepare(
      'SELECT name,model_id,provider_id,memory_enabled,external_memory FROM agents WHERE id=?',
    )
    .get(id) as Agent | undefined;
  if (!found) throw new KodaError('agent.not_found');
  return found;
}
export function textOf({ kind, title, content }: Text) {
  return { kind, title, content };
}
export function validate(d: Pick<MemoryDeps, 'redactor'>, text: Text, workspace: boolean) {
  if (
    !MemoryTextSchema.safeParse(textOf(text)).success ||
    !text.title.trim() ||
    !text.content.trim() ||
    text.title.includes('\0') ||
    text.content.includes('\0') ||
    (workspace && !['fact', 'preference'].includes(text.kind))
  )
    throw new KodaError('memory.invalid');
  if (d.redactor.containsSecret(text.title) || d.redactor.containsSecret(text.content))
    throw new KodaError('memory.contains_secret');
}
export function fold(value: string) {
  return value.normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase();
}
export function hash(t: Text) {
  return createHash('sha256')
    .update([t.kind, fold(t.title), fold(t.content)].join('\n'))
    .digest('hex');
}
export function lookup(conn: Connection, id: string) {
  return conn.prepare('SELECT * FROM memories WHERE id=?').get(id) as Row | undefined;
}
export function requireRow(conn: Connection, id: string) {
  const row = lookup(conn, id);
  if (!row || row.status === 'rejected') throw new KodaError('memory.not_found');
  return row;
}
export function duplicate(
  d: MemoryDeps,
  owner: string | null,
  text: Text,
  includeRejected = false,
) {
  return d.db.conn
    .prepare(
      `SELECT * FROM memories WHERE coalesce(agent_id,'')=? AND scope=? AND content_hash=?
 AND (status IN ('active','pending') OR (?=1 AND updated_at>?))
 ORDER BY status='rejected',updated_at DESC LIMIT 1`,
    )
    .get(
      owner ?? '',
      owner ? 'agent' : 'workspace',
      hash(text),
      Number(includeRejected),
      d.clock.now() - 7 * day,
    ) as Row | undefined;
}
export function view(r: Row) {
  return MemoryEntrySchema.parse({
    ...textOf(r),
    id: r.id,
    source: r.source,
    scope: r.scope,
    ...(r.agent_id ? { agentId: r.agent_id } : {}),
    status: r.status,
    updatedAt: toIso(r.updated_at),
    pinned: !!r.pinned,
    tainted: !!r.tainted,
    reviewedAt: r.reviewed_at === null ? null : toIso(r.reviewed_at),
    provenance: {
      ...(r.author_agent_id ? { agentId: r.author_agent_id } : {}),
      ...(r.run_id ? { runId: r.run_id } : {}),
      ...(r.session_id ? { sessionId: r.session_id } : {}),
      ...(r.conversation_id ? { conversationId: r.conversation_id } : {}),
      ...(r.message_id ? { messageId: r.message_id } : {}),
      ...(r.approval_id ? { approvalId: r.approval_id } : {}),
    },
  });
}
export function revisions(d: MemoryDeps, id: string) {
  const rows = d.db.conn
    .prepare(
      `SELECT rev,title,content,kind,changed_by changedBy,run_id runId,at FROM memory_revisions WHERE memory_id=? AND at>? ORDER BY rev DESC LIMIT 20`,
    )
    .all(id, d.clock.now() - 30 * day) as (Text & {
    rev: number;
    changedBy: string;
    runId: string | null;
    at: number;
  })[];
  return rows.map(({ at, runId, ...r }) =>
    MemoryRevisionSchema.parse({ ...r, at: toIso(at), ...(runId ? { runId } : {}) }),
  );
}
type List = Parameters<ContextService<'memory'>['list']>[0];
export function detail(r: Row, now: number) {
  return {
    ...view(r),
    stale: r.status === 'active' && r.use_count === 0 && r.created_at < now - 180 * day,
  };
}
export function list(conn: Connection, input: List, now: number) {
  const { agentId, scope, status, kind, limit, cursor } = input;
  if (agentId) agent(conn, agentId);
  const search = input.query?.trim() ? ftsExpression(input.query) : undefined;
  if (search === '') return { items: [], nextCursor: null };
  const offset = cursor
    ? z
        .string()
        .regex(/^\d{1,8}$/)
        .safeParse(cursor)
    : null;
  if (offset && !offset.success) throw new KodaError('rpc.invalid_input');
  const start = Number(cursor ?? 0);
  const where = ['m.status=?'],
    args: (string | number)[] = [status];
  if (scope !== 'both') {
    where.push('m.scope=?');
    args.push(scope);
  }
  if (agentId) {
    where.push('(m.agent_id=? OR m.agent_id IS NULL)');
    args.push(agentId);
  }
  if (kind) {
    where.push('m.kind=?');
    args.push(kind);
  }
  if (search) {
    where.push('memories_fts MATCH ?');
    args.push(search);
  }
  const rows = conn
    .prepare(
      `SELECT m.* FROM memories m ${search ? 'JOIN memories_fts ON memories_fts.rowid=m.seq' : ''} WHERE ${where.join(' AND ')}
 ORDER BY ${search ? 'bm25(memories_fts)' : 'm.pinned DESC'},m.updated_at DESC,m.seq DESC LIMIT ? OFFSET ?`,
    )
    .all(...args, limit + 1, start) as Row[];
  return {
    items: rows.slice(0, limit).map((r) => detail(r, now)),
    nextCursor: rows.length > limit ? String(start + limit) : null,
  };
}
