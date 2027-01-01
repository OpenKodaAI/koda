import type { SendInput } from '@koda/contracts/rpc/sessions';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import type { EngineCtx } from '../runs/context';
import type { RunAgent } from '../runs/ports';
import { checkJoin } from './join';
import { isMember, membersOf } from './member-rows';
import { parseMentions } from './mentions';
import type { Routed } from './ports';

/**
 * Who answers a user message (L19 §5.1). A conversation with one agent has no roles to choose
 * from, so its messages go to that agent as before.
 */

interface Chat {
  id: string;
  kind: string;
  lead_agent_id: string | null;
}

function lead(ctx: EngineCtx, chat: Chat): RunAgent {
  const agent = chat.lead_agent_id ? ctx.agents.get(chat.lead_agent_id) : undefined;
  if (!agent) throw new KodaError('agent.no_lead', { params: { conversationId: chat.id } });
  if (agent.state === 'archived')
    throw new KodaError('agent.archived', { params: { id: agent.id } });
  return agent;
}

function broughtIn(ctx: EngineCtx, input: SendInput): RunAgent[] {
  return (input.bringIn ?? []).flatMap((id) => {
    const agent = ctx.agents.get(id);
    if (!agent) throw new KodaError('agent.not_found', { params: { id } });
    return agent.state === 'archived' ? [] : [agent];
  });
}

export function route(ctx: EngineCtx, tx: WriteTx, chatId: string, input: SendInput): Routed {
  const chat = tx.conn
    .prepare('select id, kind, lead_agent_id from conversations where id = ?')
    .get(chatId) as Chat;
  const members = membersOf(tx, chatId);
  const brought = broughtIn(ctx, input);
  const shared =
    chat.kind === 'channel' || (chat.kind === 'dm' && (members.length > 1 || brought.length > 0));
  if (!shared)
    return { agents: brought.length > 0 ? brought : [lead(ctx, chat)], mode: null, joining: [] };

  const mentions = parseMentions(input.text, (handle) => ctx.agents.find(handle));
  const everyone = mentions.everyone
    ? members.flatMap((m) => {
        const agent = ctx.agents.get(m.agent_id);
        return agent && agent.state !== 'archived' ? [agent] : [];
      })
    : [];
  const answering: RunAgent[] = [];
  for (const agent of [...everyone, ...brought, ...mentions.agents])
    if (agent.state !== 'archived' && !answering.some((a) => a.id === agent.id))
      answering.push(agent);
  if (answering.length === 0) return { agents: [lead(ctx, chat)], mode: 'routed', joining: [] };

  const joining = answering
    .map((agent) => agent.id)
    .filter((id) => id !== chat.lead_agent_id && !isMember(tx, chatId, id));
  if (joining.length > 0) checkJoin(ctx, tx, chatId, joining);
  return { agents: answering, mode: everyone.length > 0 ? 'everyone' : 'mentioned', joining };
}

/** Worker conversations have no members of their own: those of the conversation above them count. */
export function homeOf(tx: Pick<WriteTx, 'conn'>, conversationId: string): string {
  return tx.conn
    .prepare(
      `with recursive up(id, origin, parent, n) as (
         select id, origin, parent_conversation_id, 0 from conversations where id = ?
         union all
         select c.id, c.origin, c.parent_conversation_id, up.n + 1
           from conversations c join up on c.id = up.parent where up.origin = 'worker' and up.n < 8)
       select id from up order by n desc limit 1`,
    )
    .pluck()
    .get(conversationId) as string;
}
