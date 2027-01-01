import { KodaError } from '@koda/contracts/errors';
import type { Agent } from '@koda/contracts/entities/agent';
import type { Conversation } from '@koda/contracts/entities/conversation';
import type { WorktreeView } from '@koda/contracts/entities/code';
import type { InputOf } from '../../procedures';
import type { MessageEntity, SessionCursor } from '@koda/contracts/entities/message';
import { dispatch } from '../runtimes/policy';
import { inspectAttachments, sendBody } from '../context/voice';
import { fail, optionalKey, record, result, str } from '../kernel';
import { sessionEvents } from '../simulator/events-stream';
import { directiveFor, slashCommands } from '../simulator/directives';
import { repliesFor } from '../simulator/replies';
import { isTerminal, QUEUE_MAX } from '../simulator/runs';
import type { ConversationLog } from '../simulator/sessions';
import { draftSession } from './conversations';
import { rewind } from './branches';
import { sessionView, switchSession } from './history';
import type { MockContext, MockHandlers } from './types';

/** Agents named in `bringIn` join the conversation with a notice line (L06 §3.2). */
function bringIn(ctx: MockContext, log: ConversationLog, ids: unknown): void {
  if (!Array.isArray(ids)) return;
  const conversation = ctx.state.conversation(log.conversationId);
  const joined: Agent['id'][] = [];
  for (const id of ids) {
    const agent = ctx.state.agent(String(id));
    if (conversation.agentIds.includes(agent.id) || joined.includes(agent.id)) continue;
    joined.push(agent.id);
    ctx.sim.sessions.append(log, 'member.joined', { agentId: agent.id, via: 'mention' }, null);
    ctx.sim.sessions.addMessage(log, { kind: 'system' }, [], {
      notice: { kind: 'agent-joined', agentId: agent.id },
    });
  }
  if (joined.length > 0)
    ctx.state.putConversation({ ...conversation, agentIds: [...conversation.agentIds, ...joined] });
}

function checkedReply(ctx: MockContext, current: Conversation, text: string) {
  const members = ctx.state.agents.filter((agent) => agent.state !== 'archived');
  const listens = ctx.state.setting('channels.everyoneListens') !== false;
  const answers = repliesFor(current, members, text, listens);
  if (!answers) fail('agent.no_lead', current.id);
  const reply = answers.replies[0];
  if (current.modelId === null && ctx.state.agent(reply.agentId).modelId === null)
    fail('agent.no_model', reply.agentId);
  if (!ctx.sim.mirrors.hostFor(current))
    dispatch(
      ctx.state,
      reply.agentId,
      current,
      current.permissionMode ?? ctx.state.agent(reply.agentId).permissions.mode,
    );
  return answers;
}
function checkQueue(log: ConversationLog) {
  if (log.runs.filter((run) => run.state === 'queued').length >= QUEUE_MAX) fail('queue.full');
}

function prepareSend(input: Record<string, unknown>, ctx: MockContext) {
  const conversation = ctx.state.conversation(str(input, 'conversationId'));
  if (conversation.origin === 'import') fail('conversation.read_only', conversation.id);
  const text = str(input, 'text');
  const uploads = Array.isArray(input.uploadIds) ? input.uploadIds : [];
  const refs = inspectAttachments(ctx.state, uploads);
  const waveforms = input.waveforms as InputOf<'sessions.send'>['waveforms'];
  if (
    waveforms?.some(
      (w) => !refs.find((file) => file.uploadId === w.uploadId)?.mime.startsWith('audio/'),
    )
  )
    fail('rpc.invalid_input');
  if (!refs.length && text.trim() === '') fail('message.empty');
  if (ctx.sim.runs.killSwitch) fail('guardrail.killed');
  const log = ctx.sim.sessions.log(conversation.id);
  bringIn(ctx, log, input.bringIn);
  const current = ctx.state.conversation(conversation.id);
  const answers = checkedReply(ctx, current, text);
  const reply = answers.replies[0];
  checkQueue(log);
  const replyToId = typeof input.replyToId === 'string' ? input.replyToId : undefined;
  if (replyToId) ctx.sim.sessions.find(replyToId);
  return { log, text, refs, conversation, reply, answers, replyToId, waveforms };
}
export function send(input: Record<string, unknown>, ctx: MockContext, rewindTo?: string) {
  const prepared = prepareSend(input, ctx);
  const { log, text, refs, conversation, reply, answers, replyToId, waveforms } = prepared;
  // An earlier retry must pass all send checks before changing the visible branch.
  if (!rewindTo) {
    const directive = directiveFor(ctx.state, conversation.id, reply.agentId, text);
    if (directive) reply.directive = directive;
  }
  if (rewindTo)
    rewind({ conversationId: conversation.id, toMessageId: rewindTo, files: 'keep' }, ctx);
  const { blocks, extra } = sendBody(ctx.state, refs, text, replyToId, waveforms);
  const steer = input.delivery === 'steer';
  if (ctx.sim.mirrors.hostOf(conversation.id))
    return sendToHost(ctx, { log, text, reply, refs, blocks, extra, steer });
  const message = ctx.sim.sessions.addMessage(log, { kind: 'user' }, blocks, extra);
  for (const file of refs) ctx.state.files.claim(file.uploadId, message.id);
  return enqueue(ctx, { log, text, answers }, message, steer);
}

type Sendable = ReturnType<typeof prepareSend>;
type ToHost = Pick<Sendable, 'log' | 'text' | 'reply' | 'refs'> &
  ReturnType<typeof sendBody> & { steer: boolean };

/** The log of a copy is the host's: a message joins it once the host has it (L24b §5.25). */
function sendToHost(ctx: MockContext, said: ToHost) {
  const { log, text, reply, refs, blocks, extra } = said;
  const { kernel, state, sim } = ctx;
  const { conversationId, sessionId } = log;
  if (said.steer) sim.mirrors.requireLink(conversationId);
  const author = { kind: 'user' as const };
  const message: MessageEntity = {
    ...{ id: kernel.newId('msg'), sessionId, author, blocks, createdAt: kernel.iso(), ...extra },
    conversationId: conversationId as MessageEntity['conversationId'],
  };
  const runId = kernel.newId('run');
  for (const file of refs) state.files.claim(file.uploadId, message.id);
  shown(ctx, log, text, message);
  const busy = log.runs.some((run) => !isTerminal(run));
  sim.mirrors.send(conversationId, {
    message,
    runId,
    deliver(ids) {
      const to = state.conversation(conversationId);
      const { permissions } = state.agent(reply.agentId);
      const mode = to.permissionMode ?? permissions.mode;
      try {
        // An agent CLI needs a login on the host, and only the host tells whether it has one.
        dispatch(state, reply.agentId, to, mode, false);
      } catch (error) {
        if (error instanceof KodaError) return error.code;
        throw error;
      }
      sim.sessions.addMessage(log, author, blocks, { ...extra, id: ids.messageId });
      const input = { inputMessageId: ids.messageId, id: ids.runId };
      sim.runs.enqueue(log, { ...reply, clientId: ctx.clientId }, input);
      return undefined;
    },
  });
  const disposition = busy ? 'queued' : 'started';
  return result({ messageId: message.id, runId, disposition }, kernel.head);
}

/** The conversation as the list shows it after a new message. */
function shown(ctx: MockContext, log: ConversationLog, text: string, message: MessageEntity) {
  // A new message also continues a queue paused after a failure (L06 §5.3 rule 4).
  ctx.state.putConversation({
    ...ctx.state.conversation(log.conversationId),
    status: 'active',
    archivedAt: null,
    finishedAt: null,
    queueState: 'open',
    preview: text.slice(0, 140),
    lastMessageId: message.id,
    lastMessageAt: message.createdAt,
  });
}

function enqueue(
  ctx: MockContext,
  { log, text, answers }: Pick<ReturnType<typeof prepareSend>, 'log' | 'text' | 'answers'>,
  message: MessageEntity,
  steer = false,
) {
  shown(ctx, log, text, message);
  const busy = log.runs.some((run) => !isTerminal(run));
  const { clientId } = ctx;
  const inputMessageId = message.id;
  const [reply, ...others] = answers.replies.map((each) => ({ ...each, clientId }));
  const { runs } = ctx.sim;
  const listening = answers.heardBy !== undefined;
  const run = runs.enqueue(log, reply ?? answers.replies[0], { inputMessageId, listening });
  for (const each of others) runs.enqueue(log, each, { inputMessageId });
  const heardBy = answers.heardBy?.map((each) => ({ ...each, clientId }));
  if (heardBy) runs.heard(log, run.id, heardBy);
  const disposition =
    run.state !== 'queued' || !busy ? 'started' : steer ? 'queued_no_steer' : 'queued';
  return result({ messageId: message.id, runId: run.id, disposition }, ctx.kernel.head);
}

type ReviewSession = Conversation | { agentId: Agent['id']; checkout(): WorktreeView['id'] };

export function sendReview(ctx: MockContext, text: string, target: ReviewSession) {
  if (ctx.sim.runs.killSwitch) fail('guardrail.killed');
  // Match the Core's text chunk size without cutting a surrogate pair.
  const blocks = Array.from(text.matchAll(/.{1,15000}/gsu), ([markdown]) => ({
    type: 'text' as const,
    markdown,
  }));
  if (blocks.length > 200) fail('context.message_too_large');
  const conversation = 'checkout' in target ? draftSession(ctx, target.agentId) : target;
  // Only the lead may answer. Quoted data cannot name another agent or a command.
  const answers = checkedReply(ctx, conversation, '');
  if ('checkout' in target) {
    conversation.worktreeId = target.checkout();
    ctx.state.putConversation(conversation, true);
  }
  const log = ctx.sim.sessions.log(conversation.id);
  checkQueue(log);
  log.tainted.add(log.sessionId);
  const message = ctx.sim.sessions.addMessage(log, { kind: 'user' }, blocks);
  enqueue(ctx, { log, text, answers }, message);
  return { sessionId: log.sessionId, worktreeId: conversation.worktreeId };
}

/** `/clear`: a new session; the transcript stays readable (L06 §3.2, L07 §5.13). */
function clear(input: Record<string, unknown>, ctx: MockContext) {
  const log = ctx.sim.sessions.log(str(input, 'conversationId'));
  if (log.reason === 'import') fail('conversation.read_only');
  if (log.runs.some((run) => !isTerminal(run))) fail('conversation.busy', log.conversationId);
  const next = switchSession(ctx, log);
  ctx.sim.sessions.addMessage(log, { kind: 'system' }, [], {
    notice: { kind: 'run', key: 'run.notice.context_cleared' },
  });
  return result({ sessionId: next }, ctx.sim.sessions.touch(log));
}

export const sessionHandlers: MockHandlers = {
  'sessions.list': (input, ctx) => {
    const log = ctx.sim.sessions.log(str(input, 'conversationId'));
    return [...log.closed, sessionView(log)];
  },
  'sessions.send': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'sessions.send', () => send(input, ctx)),
  'sessions.clear': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'sessions.clear', () => clear(input, ctx)),
  'sessions.events': (input, ctx) => {
    const conversationId = str(input, 'conversationId');
    // Fails `conversation.not_found` before the stream opens.
    ctx.sim.sessions.log(conversationId);
    const after = input.after === undefined ? undefined : (record(input.after) as SessionCursor);
    return ctx.feed.session(input.streamId, ctx.signal, (signal) =>
      sessionEvents(
        ctx.sim.sessions,
        ctx.sim.approvals,
        ctx.kernel.timers,
        conversationId,
        after,
        signal,
      ),
    );
  },
  'chat.slashCommands': (input, ctx) => slashCommands(ctx.state, str(input, 'conversationId')),
};
