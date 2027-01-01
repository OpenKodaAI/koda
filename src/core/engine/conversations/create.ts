import { CONVERSATION_LIMITS, type Conversation } from '@koda/contracts/entities/conversation';
import type { Principal } from '@koda/contracts/principal';
import { invalidateProject } from '../project-activity';
import { KodaError } from '../../kernel';
import type { WriteTx } from '../../db';
import type { CreateConversationInput, DirectoryAgent } from '../ports';
import type { ConversationsContext } from './context';
import { CONVERSATION_COLUMNS, toConversation, type ConversationRow } from './rows';

/**
 * Creating conversations (L06 §3.2, §5.10). A `dm` has exactly one member, its agent, and is
 * titled with the agent's name (`title_source = 'derived'`) unless a title is given. An agent has
 * at most one live DM: creating a second returns the existing one (the same as `openDm`), so the
 * sidebar never shows two DMs with one agent. The conversation of a task is a `dm` too, but it is
 * the task's: it is never answered as the agent's own (L17 §5.3).
 */

const VISIBLE_DM = `select ${CONVERSATION_COLUMNS} from conversations
  where kind = 'dm' and lead_agent_id = ? and deleted_at is null and hidden = 0
    and task_id is null
  order by created_at limit 1`;

function agentOrFail(ctx: ConversationsContext, agentId: string): DirectoryAgent {
  const agent = ctx.directory.get(agentId);
  if (!agent) throw new KodaError('agent.not_found', { params: { id: agentId } });
  return agent;
}

/** The target of a session is fixed here (L24b §5.5): the host of its checkout, or the one asked for. */
function targetOf(ctx: ConversationsContext, input: CreateConversationInput): string | null {
  const asked = input.hostId === 'hst_local' ? null : input.hostId;
  if (input.worktreeId !== undefined) {
    if (!ctx.requireWorktree) throw new KodaError('code.worktree_not_found');
    const { hostId } = ctx.requireWorktree(input.worktreeId);
    if (asked !== undefined && asked !== hostId)
      throw new KodaError('rpc.invalid_input', { detail: 'hostId' });
    return hostId;
  }
  if (!asked) return null;
  if (!ctx.requireHost) throw new KodaError('host.not_found');
  ctx.requireHost(asked);
  return asked;
}

function insertRow(
  ctx: ConversationsContext,
  tx: WriteTx,
  input: CreateConversationInput & { leadAgentId: string | null; title: string },
  titleSource: 'user' | 'derived',
  principal: Principal,
): Conversation {
  const hostId = targetOf(ctx, input);
  const id = ctx.ids.next('cnv');
  const now = ctx.clock.now();
  tx.conn
    .prepare(
      `insert into conversations (id, kind, title, title_source, lead_agent_id, origin,
         parent_conversation_id, hidden, permission_mode, created_at, updated_at,worktree_id,
         task_id, automation_id, host_id)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      input.kind,
      input.title,
      titleSource,
      input.leadAgentId,
      input.origin ?? 'user',
      input.parentConversationId ?? null,
      input.hidden ? 1 : 0,
      input.permissionMode ?? null,
      now,
      now,
      input.worktreeId ?? null,
      input.taskId ?? null,
      input.automationId ?? null,
      hostId,
    );
  const row = tx.conn
    .prepare(`select ${CONVERSATION_COLUMNS} from conversations where id = ?`)
    .get(id) as ConversationRow;
  ctx.record(tx, 'conversation.created', row, principal);
  ctx.touch(tx, id);
  if (input.worktreeId) {
    ctx.feed.append(tx, [{ topic: 'worktrees', entityId: input.worktreeId, op: 'upsert' }]);
    invalidateProject(ctx.feed, tx, id);
  }
  return toConversation(row);
}

/** The agent's visible DM, created when it has none. */
export function openDm(
  ctx: ConversationsContext,
  agentId: string,
  tx: WriteTx | undefined,
  options: { title?: string; principal?: Principal } = {},
): { conversation: Conversation; created: boolean } {
  return ctx.inTx(tx, (inner) => {
    const agent = agentOrFail(ctx, agentId);
    const existing = inner.conn.prepare(VISIBLE_DM).get(agent.id) as ConversationRow | undefined;
    if (existing) return { conversation: toConversation(existing), created: false };
    const title = options.title ?? agent.name.slice(0, CONVERSATION_LIMITS.titleMax);
    const conversation = insertRow(
      ctx,
      inner,
      { kind: 'dm', agentIds: [agent.id], leadAgentId: agent.id, title },
      options.title === undefined ? 'derived' : 'user',
      options.principal ?? 'system',
    );
    return { conversation, created: true };
  });
}

/**
 * The lead is the sole member until L19. Untitled sessions keep a derived, empty
 * title for the localized client placeholder until the first reply (L06 §5.10).
 */
export function createConversation(
  ctx: ConversationsContext,
  input: CreateConversationInput,
  tx: WriteTx | undefined,
  principal: Principal = 'system',
): Conversation {
  if (input.worktreeId !== undefined && input.kind !== 'session')
    throw new KodaError('rpc.invalid_input', { detail: 'worktreeId' });
  const lead = input.leadAgentId ?? input.agentIds[0];
  if (lead === undefined || !input.agentIds.includes(lead)) {
    throw new KodaError('rpc.invalid_input', { detail: 'leadAgentId' });
  }
  if (input.agentIds.length !== 1) {
    throw new KodaError('rpc.invalid_input', { detail: 'agentIds' });
  }
  if (input.kind === 'dm') {
    const own = input.origin === undefined && input.taskId === undefined;
    // The agent has one such chat, so it cannot belong to a host.
    if (own && input.hostId) throw new KodaError('rpc.invalid_input', { detail: 'hostId' });
    if (own && !input.hidden && input.permissionMode === undefined) {
      const options = input.title === undefined ? { principal } : { title: input.title, principal };
      return openDm(ctx, lead, tx, options).conversation;
    }
  }
  return ctx.inTx(tx, (inner) => {
    const agent = agentOrFail(ctx, lead);
    if (input.kind === 'channel' && input.title === undefined) {
      throw new KodaError('rpc.invalid_input', { detail: 'title' });
    }
    const title =
      input.title ??
      (input.kind === 'session' ? '' : agent.name.slice(0, CONVERSATION_LIMITS.titleMax));
    return insertRow(
      ctx,
      inner,
      { ...input, leadAgentId: lead, title },
      input.title === undefined ? 'derived' : 'user',
      principal,
    );
  });
}
