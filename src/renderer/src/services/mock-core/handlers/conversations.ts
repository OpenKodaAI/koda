import type { Agent } from '@koda/contracts/entities/agent';
import type { Conversation } from '@koda/contracts/entities/conversation';
import { fail, optionalKey, result, str } from '../kernel';
import { newConversation } from '../seed';
import { isTerminal } from '../simulator/runs';
import { conversationPage } from './lists';
import type { MockContext, MockHandlers } from './types';

const UPDATABLE = [
  'title',
  'tag',
  'pinned',
  'muted',
  'modelId',
  'providerConnectionId',
  'effort',
  'permissionMode',
  'autoCompact',
] as const;

/** The agent's DM, created on first use: a DM is unique per agent (L06 §4.1). */
export function openDm(ctx: MockContext, agent: Agent, title?: string): Conversation {
  const existing = [...ctx.state.conversations.values()].find(
    (row) => row.kind === 'dm' && row.agentIds[0] === agent.id,
  );
  if (existing) return existing;
  const id = ctx.kernel.newId('cnv');
  const conversation = newConversation(id, ctx.kernel.iso(), {
    title: title ?? agent.name,
    titleSource: title === undefined ? 'derived' : 'user',
    agentIds: [agent.id],
    leadAgentId: agent.id,
  });
  ctx.state.putConversation(conversation, true);
  return ctx.state.conversation(id);
}

export function draftSession(ctx: MockContext, agentId: Agent['id'], title?: string) {
  return newConversation(ctx.kernel.newId('cnv'), ctx.kernel.iso(), {
    kind: 'session',
    title: title ?? '',
    titleSource: title === undefined ? 'derived' : 'user',
    leadAgentId: agentId,
    agentIds: [agentId],
  });
}

function singleAgent(input: Record<string, unknown>, ctx: MockContext) {
  const agentIds = Array.isArray(input.agentIds) ? input.agentIds.map(String) : [];
  const [agentId] = agentIds;
  if (agentIds.length !== 1 || agentId === undefined) fail('rpc.invalid_input', 'agentIds');
  if (input.leadAgentId !== undefined && input.leadAgentId !== agentId)
    fail('rpc.invalid_input', 'leadAgentId');
  return ctx.state.agent(agentId);
}

function create(input: Record<string, unknown>, ctx: MockContext) {
  if (input.kind !== 'dm' && input.kind !== 'session')
    fail('conversation.kind_unsupported', String(input.kind));
  const agent = singleAgent(input, ctx);
  const title = typeof input.title === 'string' ? input.title : undefined;
  if (input.kind === 'session') {
    const worktreeId =
      typeof input.worktreeId === 'string' ? ctx.state.worktrees.get(input.worktreeId) : undefined;
    if (input.worktreeId !== undefined && !worktreeId) fail('code.worktree_not_found');
    const hostId = input.hostId === 'hst_local' ? undefined : input.hostId;
    // A worktree of the mock is on this computer.
    if (hostId !== undefined && worktreeId) fail('rpc.invalid_input', 'hostId');
    const host = hostId === undefined ? undefined : ctx.state.hosts.requireTarget(String(hostId));
    const conversation = draftSession(ctx, agent.id, title);
    if (host) conversation.hostId = host.id;
    if (worktreeId) conversation.worktreeId = worktreeId;
    ctx.state.putConversation(conversation, true);
    if (worktreeId) {
      ctx.kernel.change('worktrees', worktreeId);
      ctx.state.code.invalidateActivity(worktreeId);
    }
    return result(ctx.state.conversation(conversation.id), ctx.kernel.head);
  }
  return result(openDm(ctx, agent, title), ctx.kernel.head);
}

function update(input: Record<string, unknown>, ctx: MockContext) {
  const conversation = ctx.state.conversation(str(input, 'id'));
  const next: Record<string, unknown> = { ...conversation };
  let changed = false;
  for (const key of UPDATABLE) {
    if (input[key] === undefined) continue;
    next[key] = input[key];
    changed = true;
  }
  if (!changed) fail('rpc.invalid_input', 'nothing to update');
  if (typeof input.title === 'string') next.titleSource = 'user';
  const seq = ctx.state.putConversation(next as Conversation);
  return result(ctx.state.conversation(conversation.id), seq);
}

type Status = Conversation['status'];

function requireIdle(ctx: MockContext, id: string, force: boolean) {
  const log = ctx.sim.sessions.all().find((row) => row.conversationId === id);
  if (log && ctx.sim.runs.head(log)) {
    if (!force) fail('conversation.busy', id);
    ctx.sim.runs.stopAll(log);
  }
  return log;
}

function finishable({ kind, origin }: Conversation) {
  return kind === 'session' || origin === 'fork' || origin === 'worker';
}
function validateMove(conversation: Conversation, to: Status) {
  if (to === 'active' && conversation.origin === 'import') fail('conversation.read_only');
  if (to === 'finished' && !finishable(conversation))
    fail('conversation.kind_unsupported', conversation.kind);
}

function move(path: string, from: readonly Status[], to: Status) {
  return (input: Record<string, unknown>, ctx: MockContext) =>
    ctx.kernel.once(optionalKey(input), path, () => {
      const conversation = ctx.state.conversation(str(input, 'id'));
      validateMove(conversation, to);
      if (!from.includes(conversation.status)) return result(conversation, ctx.kernel.head);
      const log =
        to === 'active' ? undefined : requireIdle(ctx, conversation.id, input.force === true);
      const at = ctx.kernel.iso();
      const seq = ctx.state.putConversation({
        ...ctx.state.conversation(conversation.id),
        status: to,
        finishedAt: to === 'finished' ? at : to === 'active' ? null : conversation.finishedAt,
        archivedAt: to === 'archived' ? at : to === 'active' ? null : conversation.archivedAt,
      });
      if (to === 'archived' && log)
        ctx.state.tools.killJobs(new Set([log.sessionId, ...log.archived.keys()]));
      return result(ctx.state.conversation(conversation.id), seq);
    });
}

function setUnread(path: string, unread: (row: Conversation) => number) {
  return (input: Record<string, unknown>, ctx: MockContext) =>
    ctx.kernel.once(optionalKey(input), path, () => {
      const conversation = ctx.state.conversation(str(input, 'id'));
      const value = unread(conversation);
      const seq = ctx.state.putConversation({ ...conversation, unread: value });
      return result({ unread: value }, seq);
    });
}

export const conversationHandlers: MockHandlers = {
  'conversations.list': (input, ctx) => conversationPage(ctx, input),
  'conversations.get': (input, ctx) => ({
    conversation: ctx.state.conversation(str(input, 'id')),
    // The non-terminal runs (L06 §3.1): what a window opening the conversation starts from.
    runs: ctx.sim.sessions.log(str(input, 'id')).runs.filter((run) => !isTerminal(run)),
  }),
  'conversations.create': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'conversations.create', () => create(input, ctx)),
  'conversations.update': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'conversations.update', () => update(input, ctx)),
  'conversations.markRead': setUnread('conversations.markRead', () => 0),
  'conversations.markUnread': setUnread('conversations.markUnread', (row) =>
    Math.max(1, row.unread),
  ),
  'conversations.finish': move('conversations.finish', ['active'], 'finished'),
  'conversations.archive': move('conversations.archive', ['active', 'finished'], 'archived'),
  'conversations.reopen': move('conversations.reopen', ['finished', 'archived'], 'active'),
  'conversations.delete': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'conversations.delete', () => {
      const conversation = ctx.state.conversation(str(input, 'id'));
      requireIdle(ctx, conversation.id, false);
      const log = ctx.sim.sessions.log(conversation.id);
      ctx.state.tools.killJobs(new Set([log.sessionId, ...log.archived.keys()]));
      for (const row of log.messages) ctx.state.files.release(row.message.id);
      for (const [id, row] of ctx.state.compactions)
        if (row.conversationId === conversation.id) ctx.state.compactions.delete(id);
      ctx.state.conversations.delete(conversation.id);
      ctx.state.code.invalidateActivity(conversation.worktreeId);
      return result({ ok: true }, ctx.kernel.change('conversations', conversation.id, 'delete'));
    }),
};
