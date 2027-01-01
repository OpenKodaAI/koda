import type { SessionView } from '@koda/contracts/entities/session';
import { fail } from '../kernel';
import type { ConversationLog, StoredMessage } from '../simulator/sessions';
import type { MockContext } from './types';

/** L06 §5.6. A rewind inherits its target's session. A clear starts a new chain. */
export function ancestry(log: ConversationLog, start = log.sessionId): Set<string> {
  const scope = new Set<string>();
  let current: SessionView['id'] | undefined = start;
  while (current && !scope.has(current)) {
    scope.add(current);
    current = log.parents.get(current);
  }
  return scope;
}

export function transcript(log: ConversationLog, sessionId?: unknown): Set<string> {
  if (typeof sessionId !== 'string') return ancestry(log);
  if (sessionId !== log.sessionId && !log.closed.some((session) => session.id === sessionId))
    fail('session.not_found', sessionId);
  return new Set([sessionId]);
}

export function sessionView(log: ConversationLog): SessionView {
  const parentSessionId = log.parents.get(log.sessionId);
  const predecessorSessionId = log.closed.at(-1)?.id;
  return {
    id: log.sessionId,
    conversationId: log.conversationId as SessionView['conversationId'],
    reason: log.reason,
    seed: parentSessionId ? 'inherit' : log.reason === 'fork' ? 'copy' : 'empty',
    ...(parentSessionId ? { parentSessionId } : {}),
    ...(predecessorSessionId ? { predecessorSessionId } : {}),
    status: log.reason === 'import' ? 'closed' : 'active',
    createdAt: log.createdAt,
    closedAt: log.reason === 'import' ? log.createdAt : null,
    messageCount: log.messages.filter((row) => row.sessionId === log.sessionId).length,
    syncState: null,
    notEnforced: log.notEnforced ?? [],
  };
}

export function switchSession(ctx: MockContext, log: ConversationLog, target?: StoredMessage) {
  const sessions = ctx.sim.sessions;
  const from = log.sessionId;
  const next = ctx.kernel.newId('ses');
  const reason = target ? 'rewind' : 'clear';
  const at = ctx.kernel.iso();
  log.closed.push({ ...sessionView(log), notEnforced: [], status: 'closed', closedAt: at });
  if (target) {
    log.parents.set(next, target.sessionId);
    if (log.tainted.has(target.sessionId)) log.tainted.add(next);
  } else sessions.append(log, 'context.cleared', { newSessionId: next }, null);
  sessions.append(log, 'session.closed', { reason }, null);
  log.archived.set(from, log.events);
  log.sessionId = next;
  ctx.state.code.invalidateActivity(ctx.state.conversations.get(log.conversationId)?.worktreeId);
  sessions.setEnforcement(log, []);
  log.reason = reason;
  log.createdAt = at;
  log.events = [];
  sessions.publish(log, {
    kind: 'session.switched',
    fromSessionId: from,
    toSessionId: next,
    reason,
  });
  sessions.append(
    log,
    'session.opened',
    target
      ? {
          reason,
          seed: 'inherit',
          predecessorSessionId: from,
          parentSessionId: target.sessionId,
          parentSeq: Math.max(0, target.createdSeq - 1),
        }
      : { reason, seed: 'empty', predecessorSessionId: from },
    null,
  );
  return next;
}
