import type { InputOf } from '../../procedures';
import { fail, optionalKey, result, str } from '../kernel';
import type { ConversationLog } from '../simulator/sessions';
import { usable } from './providers-models';
import { MOCK_SYSTEM_INFO } from './system';
import type { MockContext, MockHandlers } from './types';

function switchModel(input: InputOf<'conversations.switchModel'>, ctx: MockContext) {
  const { state, sim } = ctx;
  const model = usable(ctx, input.modelId);
  if (model.connectionId !== input.providerConnectionId) fail('model.unavailable');
  const conversation = state.conversation(input.id);
  if (conversation.origin === 'import') fail('conversation.read_only');
  const lead = state.agents.find((agent) => agent.id === conversation.leadAgentId);
  const log = sim.sessions.log(conversation.id);
  sim.sessions.append(
    log,
    'model.switched',
    {
      from: { modelId: conversation.modelId ?? lead?.modelId ?? model.id, runtime: 'native' },
      to: { modelId: model.id, runtime: 'native' },
      handoff: false,
    },
    null,
  );
  const old = conversation.modelId ?? lead?.modelId;
  const before =
    old === model.id
      ? undefined
      : state.providers.models.find((row) => row.id === old)?.profile.name;
  const message = sim.sessions.addMessage(log, { kind: 'system' }, [], {
    notice: {
      kind: 'run',
      key: 'run.notice.model_switched',
      params: { model: model.profile.name, ...(before ? { from: before } : {}) },
    },
  });
  const seq = state.putConversation({
    ...conversation,
    modelId: model.id,
    providerConnectionId: model.connectionId,
    effort: input.effort ?? conversation.effort,
    lastMessageId: message.id,
    lastMessageAt: message.createdAt,
  });
  return result({ conversation: state.conversation(input.id), handoff: false }, seq);
}

function markdown(ctx: MockContext, log: ConversationLog, title: string) {
  const sections = [`# ${title}`];
  for (const { message } of log.messages) {
    const { status = 'complete', author, blocks } = message;
    if (message.branch === 'rewound' || !['complete', 'stopped', 'failed'].includes(status))
      continue;
    if (author.kind !== 'agent' && author.kind !== 'user') continue;
    const name =
      author.kind === 'user'
        ? 'You'
        : (ctx.state.agents.find((agent) => agent.id === author.agentId)?.name ?? author.agentId);
    const text = blocks
      .map((block) => {
        if (block.type === 'text') return block.markdown;
        if ('title' in block && typeof block.title === 'string' && block.title)
          return `> ${block.title}`;
        return '';
      })
      .filter(Boolean)
      .join('\n\n');
    if (text) sections.push(`## ${name} · ${message.createdAt}`, text);
  }
  return sections.join('\n\n') + '\n';
}

function exportTranscript(id: string, ctx: MockContext) {
  const { title } = ctx.state.conversation(id);
  const base = title
    .replace(/[^\p{L}\p{N} _-]+/gu, '')
    .trim()
    .replace(/\s+/g, '-');
  const name = (base || 'conversation').slice(0, 80);
  const path = `${MOCK_SYSTEM_INFO.dataDir}/exports/${name}.md`;
  ctx.state.exports.set(path, markdown(ctx, ctx.sim.sessions.log(id), title));
  return result({ path }, ctx.kernel.head);
}

// In memory the log already owns the projected rows. Refresh their consumers, including
// readers of a session closed by /clear.
function rebuild(ctx: MockContext, id: unknown) {
  let rebuilt = 0;
  for (const log of ctx.sim.sessions.all()) {
    const ids = [log.sessionId, ...(log.closed ?? []).map((closed) => closed.id)];
    if (id !== undefined && !ids.some((candidate) => candidate === id)) continue;
    ctx.sim.sessions.touch(log);
    rebuilt += id === undefined ? ids.length : 1;
  }
  if (id !== undefined && !rebuilt) fail('session.not_found');
  return result({ rebuilt }, ctx.kernel.head);
}

export const transcriptHandlers: MockHandlers = {
  'sessions.rebuildProjection': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'sessions.rebuildProjection', () =>
      rebuild(ctx, input.sessionId),
    ),
  'conversations.switchModel': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'conversations.switchModel', () =>
      switchModel(input as InputOf<'conversations.switchModel'>, ctx),
    ),
  'conversations.export': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'conversations.export', () =>
      exportTranscript(str(input, 'id'), ctx),
    ),
};
