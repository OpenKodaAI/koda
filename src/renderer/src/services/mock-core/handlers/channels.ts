import type { Agent } from '@koda/contracts/entities/agent';
import type { Conversation } from '@koda/contracts/entities/conversation';
import { CHANNEL_LIMITS } from '../../limits';
import type { InputOf, OutputOf } from '../../procedures';
import { refuse } from '../automations/refuse';
import { fail, optionalKey, result, str } from '../kernel';
import { newConversation } from '../seed';
import type { MockContext, MockHandler, MockHandlers } from './types';

/** `channels.*` of the mock Core (L19 §3.1, §3.2, §5.5): who is in a conversation and who leads. */

type AgentId = Agent['id'];
const BUSY = new Set(['running', 'waiting_approval', 'waiting_input']);

function checkAgents(ctx: MockContext, ids: readonly string[]): void {
  for (const id of ids) {
    const agent = ctx.state.agents.find((row) => row.id === id);
    if (!agent) refuse('agent.not_found', { id });
    if (agent.state === 'archived') refuse('agent.archived', { id });
  }
}

function checkCount(count: number): void {
  if (count > CHANNEL_LIMITS.members)
    refuse('channel.too_many_members', { max: CHANNEL_LIMITS.members });
}

function find(ctx: MockContext, input: Record<string, unknown>, ...kinds: string[]): Conversation {
  const row = ctx.state.conversation(str(input, 'conversationId'));
  if (!kinds.includes(row.kind) || row.origin === 'import' || row.origin === 'worker')
    refuse('conversation.kind_unsupported', { kind: row.kind });
  return row;
}

function members(ctx: MockContext, id: string): OutputOf<'channels.members'> {
  const { agentIds, leadAgentId } = ctx.state.conversation(id);
  const ids = agentIds.length > 0 ? agentIds : leadAgentId ? [leadAgentId] : [];
  const runs = ctx.sim.sessions.all().flatMap((log) => log.runs);
  return ids.map((agentId) => ({
    agentId,
    role: agentId === leadAgentId ? 'lead' : 'member',
    busy: runs.some((run) => run.agentId === agentId && BUSY.has(run.state)),
  }));
}

function create(input: InputOf<'channels.create'>, ctx: MockContext): Conversation {
  checkCount(input.agentIds.length);
  if (!input.agentIds.includes(input.leadAgentId)) fail('channel.lead_not_member');
  checkAgents(ctx, input.agentIds);
  const id = ctx.kernel.newId('cnv');
  ctx.state.putConversation(
    newConversation(id, ctx.kernel.iso(), {
      kind: 'channel',
      title: input.title.trim(),
      titleSource: 'user',
      tag: input.tag ?? null,
      agentIds: input.agentIds as AgentId[],
      leadAgentId: input.leadAgentId as AgentId,
    }),
    true,
  );
  return ctx.state.conversation(id);
}

function add(input: Record<string, unknown>, ctx: MockContext): Conversation {
  const row = find(ctx, input, 'channel', 'dm');
  const agentId = str(input, 'agentId') as AgentId;
  checkAgents(ctx, [agentId]);
  if (row.agentIds.includes(agentId) || row.leadAgentId === agentId) return row;
  checkCount(row.agentIds.length + 1);
  ctx.sim.sessions.addMessage(ctx.sim.sessions.log(row.id), { kind: 'system' }, [], {
    notice: { kind: 'agent-joined', agentId },
  });
  ctx.state.putConversation({ ...row, agentIds: [...row.agentIds, agentId] });
  return ctx.state.conversation(row.id);
}

function remove(input: Record<string, unknown>, ctx: MockContext): Conversation {
  const row = find(ctx, input, 'channel', 'dm');
  const agentId = str(input, 'agentId');
  if (row.leadAgentId === agentId) fail('channel.cannot_remove_lead');
  if (!row.agentIds.some((id) => id === agentId)) return row;
  for (const run of ctx.sim.sessions.log(row.id).runs)
    if (run.agentId === agentId) ctx.sim.runs.stop(run.id);
  const next = ctx.state.conversation(row.id);
  ctx.state.putConversation({ ...next, agentIds: next.agentIds.filter((id) => id !== agentId) });
  return ctx.state.conversation(row.id);
}

function setLead(input: Record<string, unknown>, ctx: MockContext): Conversation {
  const row = find(ctx, input, 'channel');
  const agentId = str(input, 'agentId') as AgentId;
  if (!row.agentIds.includes(agentId)) refuse('channel.not_member', { agentId });
  checkAgents(ctx, [agentId]);
  if (row.leadAgentId === agentId) return row;
  ctx.state.putConversation({ ...row, leadAgentId: agentId });
  return ctx.state.conversation(row.id);
}

const command =
  (path: string, run: (input: Record<string, unknown>, ctx: MockContext) => Conversation) =>
  (...[input, ctx]: Parameters<MockHandler>) =>
    ctx.kernel.once(optionalKey(input), path, () => {
      const value = run(input, ctx);
      return result(value, ctx.kernel.head);
    });

export const channelHandlers: MockHandlers = {
  'channels.members': (input, ctx) => members(ctx, str(input, 'conversationId')),
  'channels.create': command('channels.create', (input, ctx) =>
    create(input as unknown as InputOf<'channels.create'>, ctx),
  ),
  'channels.addMember': command('channels.addMember', add),
  'channels.removeMember': command('channels.removeMember', remove),
  'channels.setLead': command('channels.setLead', setLead),
};
