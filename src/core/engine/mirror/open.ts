import type { Id } from '@koda/contracts/ids';
import type { Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import type { EngineCtx } from '../runs/context';
import { activeSession, openSession, readSession, type SessionRow } from '../sessions/sessions';
import type { MirrorCommand } from './ports';
import { readMirror, type Mirror } from './rows';

/** What a session on a host may be asked for now (L24b §5.22, §5.24). Nothing is written before. */
export function hostFor(
  ctx: EngineCtx,
  hostId: string,
  command: MirrorCommand,
  link: 'any' | 'up' = 'any',
) {
  if (!ctx.hosts) throw new KodaError('core.internal', { detail: 'no port to the hosts' });
  const runs = ctx.hosts;
  if (!runs.isSupported(hostId, command))
    throw new KodaError('host.unsupported_operation', { params: { hostId, command } });
  // A message may go at any time: its deletion waits like everything else that is owed.
  const why = command === 'delete' ? undefined : runs.refusal(hostId);
  if (why) throw new KodaError(why, { params: { hostId } });
  if (link === 'up' && !runs.linked(hostId))
    throw new KodaError('host.offline', { params: { hostId } });
  return runs;
}

/** A session whose link to its host was cut takes no more words (L24b §4.5). */
export function requireLive(mirror: Mirror, event: string): Mirror {
  if (mirror.sync_state === 'detached' || mirror.status !== 'active')
    throw new KodaError('run.invalid_transition', { params: { state: mirror.sync_state, event } });
  return mirror;
}

/** The mirror that the conversation writes to now, when its active session is one. */
export function activeMirror(ctx: EngineCtx, conversationId: string): Mirror | undefined {
  const session = activeSession(ctx.db, conversationId);
  return session && readMirror(ctx.db, session.id);
}

/** Whether the next run of the conversation is its host's own. */
export function livesOnHost(ctx: EngineCtx, conversationId: string): boolean {
  if (activeMirror(ctx, conversationId)) return true;
  const hostId = ctx.db.conn
    .prepare('select host_id from conversations where id = ?')
    .pluck()
    .get(conversationId) as string | null | undefined;
  return !!hostId && ctx.hosts?.mirrors(hostId) === true;
}

/**
 * The mirror that a message to this conversation goes to, opened when there is none. A session
 * that this Core ran itself, or the copy of a fork, goes on in the mirror as its history.
 */
export function mirrorFor(
  ctx: EngineCtx,
  tx: WriteTx,
  conversationId: string,
  principal: Principal,
  options: {
    /** Starts without the history. */
    fresh?: boolean;
    /** Goes on from a session that was cut from its host (`hosts.reattachMirror`). */
    again?: boolean;
    id?: Id<'ses'>;
  } = {},
): Mirror | undefined {
  const current = activeSession(tx, conversationId);
  const mirror = current && readMirror(tx, current.id);
  const { fresh, again, id } = options;
  if (mirror && !fresh && !(again && mirror.sync_state === 'detached'))
    return requireLive(mirror, 'send');
  const hostId = tx.conn
    .prepare('select host_id from conversations where id = ?')
    .pluck()
    .get(conversationId) as string | null | undefined;
  if (!hostId || !ctx.hosts?.mirrors(hostId)) return;
  return readMirror(tx, openNext(ctx, tx, { conversationId, principal, current, fresh, id }));
}

/** The next session of a conversation, with the one before it as its history. */
export function openNext(
  ctx: EngineCtx,
  tx: WriteTx,
  next: {
    conversationId: string;
    principal: Principal;
    current: SessionRow | undefined;
    fresh?: boolean | undefined;
    id?: Id<'ses'> | undefined;
  },
): Id<'ses'> {
  const { conversationId, principal, current, fresh, id } = next;
  const history =
    !fresh &&
    current &&
    tx.conn.prepare('select 1 from messages where session_id = ? limit 1').get(current.id);
  return openSession(ctx, tx, {
    conversationId,
    principal,
    ...(id ? { id } : {}),
    ...(history && current
      ? {
          reason: 'handoff' as const,
          seed: 'inherit' as const,
          parentSessionId: current.id,
          parentSeq: current.last_seq,
        }
      : { reason: 'new' as const, seed: 'empty' as const }),
  });
}

/** The conversation goes, and with it what its hosts hold of it (L24b §5.23). */
export function closeMirrors(ctx: EngineCtx, tx: WriteTx, conversationId: string) {
  const ids = tx.conn
    .prepare('select id from sessions where conversation_id = ? and sync_state is not null')
    .pluck()
    .all(conversationId) as string[];
  for (const id of ids) ctx.hosts?.closed(tx, id, { delete: true });
}

/** The mirrors that a session continues, itself first. Its history is in all of them. */
function mirrorChain(tx: Pick<WriteTx, 'conn'>, sessionId: string): Mirror[] {
  const out: Mirror[] = [];
  const seen = new Set<string>();
  for (let id: string | null = sessionId; id && !seen.has(id);) {
    seen.add(id);
    const mirror = readMirror(tx, id);
    if (mirror) out.push(mirror);
    const session = readSession(tx, id);
    id = session?.seed === 'inherit' ? session.parent_session_id : null;
  }
  return out;
}

/** The history of the session is let go: what its host holds of it may be closed (L24b §5.23). */
export function closeChain(ctx: EngineCtx, tx: WriteTx, sessionId: string) {
  for (const mirror of mirrorChain(tx, sessionId))
    if (mirror.sync_state !== 'detached') ctx.hosts?.closed(tx, mirror.id, { delete: false });
}
