import type { Id } from '@koda/contracts/ids';
import {
  SessionViewSchema,
  type SessionReason,
  type SessionSeed,
  type SessionView,
} from '@koda/contracts/entities/session';
import type { Principal } from '@koda/contracts/principal';
import { invalidateProject } from '../project-activity';
import { KodaError, toIso } from '../../kernel';
import type { Db, WriteTx } from '../../db';
import type { EngineCtx } from '../runs/context';
import { readMirror } from '../mirror/rows';
import { markerColumn, uncoveredKeys } from './enforcement';

/**
 * Sessions (L06 §2.2): a conversation has exactly one `active` session; `/clear`, a rewind (and at
 * M6 a handoff) close it and open the next. Opening with seed `copy`, `inherit` or `handoff`
 * copies the source's taint in the same transaction (R56); only `empty` starts clean. The live
 * stream is told after commit (`session.switched`, §5.2 step 6).
 */

export interface SessionRow {
  id: Id<'ses'>;
  conversation_id: string;
  opened_reason: SessionReason;
  seed: SessionSeed;
  parent_session_id: string | null;
  parent_seq: number | null;
  predecessor_session_id: string | null;
  copy_state: string | null;
  status: 'active' | 'closed';
  last_seq: number;
  sync_state: string | null;
  created_at: number;
  closed_at: number | null;
}

export function readSession(db: Pick<Db, 'conn'>, id: string): SessionRow | undefined {
  return db.conn.prepare('select * from sessions where id = ?').get(id) as SessionRow | undefined;
}

export function activeSession(
  db: Pick<Db, 'conn'>,
  conversationId: string,
): SessionRow | undefined {
  return db.conn
    .prepare("select * from sessions where conversation_id = ? and status = 'active'")
    .get(conversationId) as SessionRow | undefined;
}

export interface OpenSessionInput {
  id?: Id<'ses'>;
  conversationId: string;
  reason: SessionReason;
  seed: SessionSeed;
  principal: Principal;
  parentSessionId?: string;
  parentSeq?: number;
  /** Seed `copy`: the fork's source (L06 §5.6); `copy_state` starts `copying`. */
  copiedFrom?: { conversationId: string; sessionId: string; upToSeq: number };
  /** The session whose taint the new one inherits (R56); defaults to the parent or predecessor. */
  taintFrom?: string;
  /** The log stays this Core's, though the host has its own (the copy of a fork, L24b §5.24). */
  local?: boolean;
  /** The session of the host that this one mirrors, when it is there already. */
  mirrorOf?: string;
}

/** Closes the active session. The log of a mirror gets its last event from the host (§5.17). */
function closePrevious(ctx: EngineCtx, tx: WriteTx, input: OpenSessionInput, nextId: string) {
  const previous = activeSession(tx, input.conversationId);
  if (!previous) return;
  const mirror = readMirror(tx, previous.id);
  if (!mirror || mirror.sync_state === 'detached') {
    if (input.reason === 'clear') {
      ctx.log.append(tx, previous.id, {
        type: 'context.cleared',
        payload: { newSessionId: nextId },
        principal: input.principal,
      });
    }
    ctx.log.append(tx, previous.id, {
      type: 'session.closed',
      payload: { reason: input.reason },
      principal: input.principal,
    });
  }
  tx.conn
    .prepare("update sessions set status = 'closed', closed_at = ? where id = ?")
    .run(ctx.clock.now(), previous.id);
  return previous;
}

/** Closes the active session of a conversation and opens no other: a host is done with it. */
export function closeSession(ctx: EngineCtx, tx: WriteTx, id: string, principal: Principal): void {
  const row = readSession(tx, id);
  if (row?.status !== 'active') return;
  ctx.log.append(tx, id, { type: 'session.closed', payload: { reason: 'clear' }, principal });
  tx.conn
    .prepare("update sessions set status = 'closed', closed_at = ? where id = ?")
    .run(ctx.clock.now(), id);
  tx.conn
    .prepare('update conversations set active_session_id = null where active_session_id = ?')
    .run(id);
  tx.afterCommit(() => ctx.cli?.endSession(id));
}

/** Closes the active session (if any) and opens the next one; returns the new session's id. */
export function openSession(ctx: EngineCtx, tx: WriteTx, input: OpenSessionInput): Id<'ses'> {
  if (input.reason !== 'rewind' && ctx.maintenance.has(input.conversationId))
    throw new KodaError('conversation.busy');
  const now = ctx.clock.now();
  const id = input.id ?? ctx.ids.next('ses');
  const previous = closePrevious(ctx, tx, input, id);
  const hostId = tx.conn
    .prepare('select host_id from conversations where id = ?')
    .pluck()
    .get(input.conversationId) as string | null | undefined;
  const mirror = !input.local && !!hostId && ctx.hosts?.mirrors(hostId) === true;
  tx.conn
    .prepare(
      `insert into sessions (id, conversation_id, opened_reason, seed, parent_session_id,
         parent_seq, predecessor_session_id, copy_state, status, last_seq, created_at, host_id,
         sync_state, mirror_of)
       values (?, ?, ?, ?, ?, ?, ?, ?, 'active', 0, ?, ?, ?, ?)`,
    )
    .run(
      id,
      input.conversationId,
      input.reason,
      input.seed,
      input.parentSessionId ?? null,
      input.parentSeq ?? null,
      previous?.id ?? null,
      input.seed === 'copy' ? 'copying' : null,
      now,
      hostId ?? null,
      mirror ? 'behind' : null,
      mirror ? (input.mirrorOf ?? null) : null,
    );
  tx.conn
    .prepare('update conversations set active_session_id = ? where id = ?')
    .run(id, input.conversationId);
  invalidateProject(ctx.feed, tx, input.conversationId);
  if (!mirror)
    ctx.log.append(tx, id, {
      type: 'session.opened',
      principal: input.principal,
      payload: {
        reason: input.reason,
        seed: input.seed,
        ...(input.parentSessionId ? { parentSessionId: input.parentSessionId } : {}),
        ...(input.parentSeq === undefined ? {} : { parentSeq: input.parentSeq }),
        ...(previous ? { predecessorSessionId: previous.id } : {}),
        ...(input.copiedFrom ? { copiedFrom: input.copiedFrom } : {}),
      },
    });
  const taintFrom = input.taintFrom ?? input.parentSessionId ?? previous?.id;
  if (input.seed !== 'empty' && taintFrom) ctx.taint.seed(taintFrom, id, tx);
  if (previous) {
    tx.afterCommit(() => ctx.cli?.endSession(previous.id));
    tx.afterCommit(() =>
      ctx.hub.publish(input.conversationId, {
        kind: 'session.switched',
        fromSessionId: previous.id,
        toSessionId: id,
        reason: input.reason,
      }),
    );
  }
  return id;
}

/** A transcript can have a read cursor even when its history is permanently closed. */
export function transcriptHead(db: Pick<Db, 'conn'>, conversationId: string) {
  const active = activeSession(db, conversationId);
  if (active) return active;
  return db.conn
    .prepare(
      `select s.* from sessions s join conversations c on c.id=s.conversation_id
     where c.id=? and c.origin='import' and s.status='closed' order by s.created_at desc,s.rowid desc limit 1`,
    )
    .get(conversationId) as SessionRow | undefined;
}

/** The active session, opened (`new`, seed `empty`) on the conversation's first message. */
export function ensureActive(
  ctx: EngineCtx,
  tx: WriteTx,
  conversationId: string,
  principal: Principal,
): SessionRow {
  const current = activeSession(tx, conversationId);
  if (current) return current;
  if (
    tx.conn
      .prepare("select 1 from conversations where id=? and origin='import'")
      .get(conversationId)
  )
    throw new KodaError('conversation.read_only');
  const id = openSession(ctx, tx, { conversationId, reason: 'new', seed: 'empty', principal });
  const row = readSession(tx, id);
  if (!row) throw new KodaError('core.internal', { detail: 'session not written' });
  return row;
}

/** `sessions.list` (L06 §3.1): every session of the conversation, oldest first. */
export function listSessions(ctx: EngineCtx, conversationId: string): SessionView[] {
  const rows = ctx.db.conn
    .prepare(
      `select s.*, ${markerColumn('session')}, (select count(*) from messages m where m.session_id = s.id) as message_count
         from sessions s where s.conversation_id = ? order by s.created_at, s.rowid`,
    )
    .all(conversationId) as (SessionRow & { message_count: number; uncovered_rows: string })[];
  return rows.map((row) =>
    SessionViewSchema.parse({
      id: row.id,
      conversationId: row.conversation_id,
      reason: row.opened_reason,
      seed: row.seed,
      ...(row.parent_session_id ? { parentSessionId: row.parent_session_id } : {}),
      ...(row.predecessor_session_id ? { predecessorSessionId: row.predecessor_session_id } : {}),
      status: row.status,
      createdAt: toIso(row.created_at),
      closedAt: row.closed_at === null ? null : toIso(row.closed_at),
      messageCount: row.message_count,
      syncState: row.sync_state,
      notEnforced: row.status === 'active' ? uncoveredKeys(row.uncovered_rows) : [],
    }),
  );
}
