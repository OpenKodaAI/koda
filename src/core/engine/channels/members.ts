import type { Conversation } from '@koda/contracts/entities/conversation';
import {
  CHANNEL_LIMITS,
  ChannelMembersSchema,
  type ChannelMember,
} from '@koda/contracts/entities/workers';
import type { Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import { CONVERSATION_COLUMNS, toConversation, type ConversationRow } from '../conversations/rows';
import type { Committed } from '../runs/commands';
import type { EngineCtx } from '../runs/context';
import { ensureActive } from '../sessions/sessions';
import {
  checkAgents,
  checkJoin,
  ensureLeadRow,
  insertMember,
  joinConversation,
  touchMembers,
} from './join';
import { isMember, membersOf } from './member-rows';

/** `channels.*` (L19 §3.1, §3.2, §5.5): who is in a conversation, and who leads it. */

export interface CreateChannel {
  title: string;
  tag?: string | undefined;
  agentIds: readonly string[];
  leadAgentId: string;
}
interface ByMember {
  conversationId: string;
  agentId: string;
}

export function requireChat(tx: Pick<WriteTx, 'conn'>, id: string): ConversationRow {
  const row = tx.conn
    .prepare(
      `select ${CONVERSATION_COLUMNS} from conversations where id = ? and deleted_at is null`,
    )
    .get(id) as ConversationRow | undefined;
  if (!row) throw new KodaError('conversation.not_found', { params: { id } });
  return row;
}

function requireKind(row: ConversationRow, ...kinds: string[]): void {
  if (!kinds.includes(row.kind) || row.origin === 'import' || row.origin === 'worker')
    throw new KodaError('conversation.kind_unsupported', { params: { kind: row.kind } });
}

export function createMembers(
  ctx: EngineCtx,
  /** Ends the work of an agent in one conversation, in the caller's transaction. */
  cancelWork: (tx: WriteTx, conversationId: string, agentId: string) => void,
) {
  const result = (tx: WriteTx, id: string, changeSeq: number): Committed<Conversation> => ({
    value: toConversation(requireChat(tx, id)),
    changeSeq,
  });

  const recordMember = (
    tx: WriteTx,
    name: 'channel.member_added' | 'channel.member_removed' | 'channel.lead_changed',
    input: ByMember,
    principal: Principal,
  ) =>
    ctx.record(tx, name, { ...input }, principal, {
      kind: 'conversation',
      id: input.conversationId,
    });

  const setLeadIn = (tx: WriteTx, input: ByMember, principal: Principal): number => {
    // One lead at a time: the old one steps back before the new one takes the row.
    tx.conn
      .prepare("update conversation_members set role = 'member' where conversation_id = ?")
      .run(input.conversationId);
    tx.conn
      .prepare(
        "update conversation_members set role = 'lead' where conversation_id = ? and agent_id = ?",
      )
      .run(input.conversationId, input.agentId);
    tx.conn
      .prepare('update conversations set lead_agent_id = ? where id = ?')
      .run(input.agentId, input.conversationId);
    recordMember(tx, 'channel.lead_changed', input, principal);
    return touchMembers(ctx, tx, input.conversationId);
  };

  function addAll(
    { conversationId, agentIds }: { conversationId: string; agentIds: readonly string[] },
    principal: Principal,
  ): Committed<Conversation> {
    return ctx.db.write((tx) => {
      const row = requireChat(tx, conversationId);
      requireKind(row, 'channel', 'dm');
      const joining = agentIds.filter(
        (id) => !isMember(tx, row.id, id) && row.lead_agent_id !== id,
      );
      checkJoin(ctx, tx, row.id, agentIds);
      if (joining.length > 0) {
        const session = ensureActive(ctx, tx, row.id, principal);
        for (const agentId of joining)
          joinConversation(ctx, tx, {
            ...{ conversationId, agentId, sessionId: session.id, via: 'added', principal },
          });
      }
      return result(tx, row.id, ctx.feed.head());
    });
  }

  return {
    list(conversationId: string): ChannelMember[] {
      const row = requireChat(ctx.db, conversationId);
      const busy = ctx.db.conn.prepare(
        `select 1 from runs where agent_id = ?
           and status in ('running', 'waiting_approval', 'waiting_input') limit 1`,
      );
      const members = membersOf(ctx.db, conversationId).map((m) => ({
        agentId: m.agent_id,
        role: m.role,
      }));
      const lone =
        members.length === 0 && row.lead_agent_id
          ? [{ agentId: row.lead_agent_id, role: 'lead' }]
          : members;
      return ChannelMembersSchema.parse(
        lone.map((m) => ({ ...m, busy: busy.get(m.agentId) !== undefined })),
      );
    },

    create(input: CreateChannel, principal: Principal): Committed<Conversation> {
      if (input.agentIds.length > CHANNEL_LIMITS.members)
        throw new KodaError('channel.too_many_members', {
          params: { max: CHANNEL_LIMITS.members },
        });
      if (!input.agentIds.includes(input.leadAgentId))
        throw new KodaError('channel.lead_not_member');
      return ctx.db.write((tx) => {
        const id = ctx.ids.next('cnv');
        checkAgents(ctx, input.agentIds);
        const now = ctx.clock.now();
        tx.conn
          .prepare(
            `insert into conversations (id, kind, title, title_source, tag, lead_agent_id, origin,
               created_at, updated_at) values (?, 'channel', ?, 'user', ?, ?, 'user', ?, ?)`,
          )
          .run(id, input.title, input.tag ?? null, input.leadAgentId, now, now);
        for (const agentId of input.agentIds)
          insertMember(ctx, tx, {
            conversationId: id,
            agentId,
            role: agentId === input.leadAgentId ? 'lead' : 'member',
            via: 'created',
            by: principal,
          });
        ctx.record(tx, 'conversation.created', { conversationId: id, kind: 'channel' }, principal, {
          kind: 'conversation',
          id,
        });
        for (const agentId of input.agentIds)
          recordMember(tx, 'channel.member_added', { conversationId: id, agentId }, principal);
        return result(tx, id, ctx.touch(tx, id));
      });
    },

    add: ({ conversationId, agentId }: ByMember, principal: Principal) =>
      addAll({ conversationId, agentIds: [agentId] }, principal),

    /** All of them or none (L19 §3.5). */
    addAll,

    remove(input: ByMember, principal: Principal): Committed<Conversation> {
      return ctx.db.write((tx) => {
        const row = requireChat(tx, input.conversationId);
        requireKind(row, 'channel', 'dm');
        if (row.lead_agent_id === input.agentId) throw new KodaError('channel.cannot_remove_lead');
        if (!isMember(tx, row.id, input.agentId)) return result(tx, row.id, ctx.feed.head());
        cancelWork(tx, row.id, input.agentId);
        tx.conn
          .prepare('delete from conversation_members where conversation_id = ? and agent_id = ?')
          .run(row.id, input.agentId);
        recordMember(tx, 'channel.member_removed', input, principal);
        return result(tx, row.id, touchMembers(ctx, tx, row.id));
      });
    },

    setLead(input: ByMember, principal: Principal): Committed<Conversation> {
      return ctx.db.write((tx) => {
        const row = requireChat(tx, input.conversationId);
        requireKind(row, 'channel');
        ensureLeadRow(ctx, tx, row.id);
        if (!isMember(tx, row.id, input.agentId))
          throw new KodaError('channel.not_member', { params: { agentId: input.agentId } });
        checkAgents(ctx, [input.agentId]);
        if (row.lead_agent_id === input.agentId) return result(tx, row.id, ctx.feed.head());
        return result(tx, row.id, setLeadIn(tx, input, principal));
      });
    },

    /**
     * After an agent was deleted (§5.5): its rows are gone. A channel without members is archived,
     * and one without a lead gets its first remaining member.
     */
    repair(tx: WriteTx): void {
      const broken = tx.conn
        .prepare(
          `select id from conversations c where kind = 'channel' and deleted_at is null
              and lead_agent_id is null and status <> 'archived' and not exists (select 1 from conversation_members m
                where m.conversation_id = c.id and m.role = 'lead')`,
        )
        .pluck()
        .all() as string[];
      for (const id of broken) {
        const heir = membersOf(tx, id)[0];
        if (heir) {
          setLeadIn(tx, { conversationId: id, agentId: heir.agent_id }, 'system');
          continue;
        }
        const now = ctx.clock.now();
        tx.conn
          .prepare(
            `update conversations set status = 'archived', archived_at = ?, rev = rev + 1,
               updated_at = ? where id = ?`,
          )
          .run(now, now, id);
        ctx.record(tx, 'conversation.archived', { conversationId: id, kind: 'channel' }, 'system', {
          kind: 'conversation',
          id,
        });
        ctx.touch(tx, id);
      }
    },
  };
}

export type Members = ReturnType<typeof createMembers>;
