import { CHANNEL_LIMITS } from '@koda/contracts/entities/workers';
import type { Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import { appendMessage, nextOrd } from '../messages/append';
import type { EngineCtx } from '../runs/context';
import { isMember, membersOf } from './member-rows';

/** Adding an agent to a conversation (L19 §5.5), for the members panel, a mention or a destination. */

export interface JoinInput {
  conversationId: string;
  sessionId: string;
  agentId: string;
  via: 'added' | 'mention' | 'destination';
  principal: Principal;
}

export function insertMember(
  ctx: Pick<EngineCtx, 'clock'>,
  tx: WriteTx,
  input: {
    conversationId: string;
    agentId: string;
    role: 'lead' | 'member';
    via: JoinInput['via'] | 'created';
    by: Principal;
    at?: number;
  },
): void {
  tx.conn
    .prepare(
      `insert into conversation_members
         (conversation_id, agent_id, role, joined_at, joined_via, joined_by, position)
       select ?, ?, ?, ?, ?, ?, coalesce(max(position) + 1, 0)
         from conversation_members where conversation_id = ?`,
    )
    .run(
      input.conversationId,
      input.agentId,
      input.role,
      input.at ?? ctx.clock.now(),
      input.via,
      input.by,
      input.conversationId,
    );
}

/** A dm gets the row of its own agent, the lead, together with its second member. */
export function ensureLeadRow(ctx: EngineCtx, tx: WriteTx, conversationId: string): void {
  const row = tx.conn
    .prepare(
      `select lead_agent_id, created_at from conversations c where id = ? and lead_agent_id is not null
         and not exists (select 1 from conversation_members m
                          where m.conversation_id = c.id
                            and (m.role = 'lead' or m.agent_id = c.lead_agent_id))`,
    )
    .get(conversationId) as { lead_agent_id: string; created_at: number } | undefined;
  if (row)
    insertMember(ctx, tx, {
      conversationId,
      agentId: row.lead_agent_id,
      role: 'lead',
      via: 'created',
      by: 'system',
      at: row.created_at,
    });
}

export function checkAgents(ctx: EngineCtx, agentIds: readonly string[]): void {
  for (const id of agentIds) {
    const agent = ctx.agents.get(id);
    if (!agent) throw new KodaError('agent.not_found', { params: { id } });
    if (agent.state === 'archived') throw new KodaError('agent.archived', { params: { id } });
  }
}

/** Refuses agents that cannot join. Nothing is written. */
export function checkJoin(
  ctx: EngineCtx,
  tx: Pick<WriteTx, 'conn'>,
  conversationId: string,
  agentIds: readonly string[],
): void {
  checkAgents(ctx, agentIds);
  const members = membersOf(tx, conversationId);
  const lead = members.some((m) => m.role === 'lead') ? 0 : 1;
  const joining = agentIds.filter((id) => !members.some((m) => m.agent_id === id));
  if (joining.length > 0 && members.length + lead + joining.length > CHANNEL_LIMITS.members)
    throw new KodaError('channel.too_many_members', { params: { max: CHANNEL_LIMITS.members } });
}

/** False, with nothing written, when the agent is a member already. */
export function joinConversation(ctx: EngineCtx, tx: WriteTx, input: JoinInput): boolean {
  const { conversationId, agentId, principal } = input;
  if (isMember(tx, conversationId, agentId)) return false;
  const lead = tx.conn
    .prepare('select lead_agent_id from conversations where id = ?')
    .pluck()
    .get(conversationId);
  if (lead === agentId) return false;
  checkJoin(ctx, tx, conversationId, [agentId]);
  ensureLeadRow(ctx, tx, conversationId);
  insertMember(ctx, tx, { conversationId, agentId, role: 'member', via: input.via, by: principal });
  appendMessage(
    ctx.log,
    tx,
    input.sessionId,
    {
      messageId: ctx.ids.next('msg'),
      ord: nextOrd(tx, conversationId),
      author: { kind: 'system' },
      blocks: [],
      notice: { kind: 'agent-joined', agentId },
    },
    principal,
  );
  ctx.record(tx, 'channel.member_added', { conversationId, agentId }, principal, {
    kind: 'conversation',
    id: conversationId,
  });
  touchMembers(ctx, tx, conversationId);
  return true;
}

export function touchMembers(ctx: EngineCtx, tx: WriteTx, conversationId: string): number {
  tx.conn
    .prepare('update conversations set rev = rev + 1, updated_at = ? where id = ?')
    .run(ctx.clock.now(), conversationId);
  return ctx.touch(tx, conversationId);
}
