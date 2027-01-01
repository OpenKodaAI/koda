import type { Conversation } from '@koda/contracts/entities/conversation';
import type { MessageEntity } from '@koda/contracts/entities/message';
import { fail, optionalKey, result, str } from '../kernel';
import { newConversation } from '../seed';
import { isTerminal } from '../simulator/runs';
import type { ConversationLog, StoredMessage } from '../simulator/sessions';
import { ancestry, switchSession } from './history';
import type { MockContext, MockHandlers } from './types';

/** A message the model sees: not deleted, not a draft of a stream, not on a rewound branch. */
const copyable = (row: StoredMessage) =>
  row.message.branch !== 'rewound' &&
  (row.message.status === undefined ||
    row.message.status === 'complete' ||
    row.message.status === 'stopped' ||
    row.message.status === 'failed');

/** `conversations.fork` (L06 §5.6): the fork point is a complete message of the current branch. */
function fork(input: Record<string, unknown>, ctx: MockContext) {
  const { log, stored } = ctx.sim.sessions.find(str(input, 'fromMessageId'));
  const complete = stored.message.status === undefined || stored.message.status === 'complete';
  if (!complete || stored.message.branch === 'rewound')
    fail('fork.invalid_point', stored.message.id);
  const source = ctx.state.conversation(log.conversationId);
  if (source.kind === 'session') ctx.sim.mirrors.requireLink(source.id);
  const id = ctx.kernel.newId('cnv');
  const title =
    typeof input.title === 'string' ? input.title : `${source.title} (fork)`.slice(0, 200);
  const conversation: Conversation = newConversation(id, ctx.kernel.iso(), {
    kind: source.kind,
    title,
    titleSource: typeof input.title === 'string' ? 'user' : 'derived',
    tag: source.tag,
    agentIds: source.agentIds,
    leadAgentId: source.leadAgentId,
    origin: 'fork',
    parentConversationId: source.id,
    modelId: source.modelId,
    providerConnectionId: source.providerConnectionId,
    effort: source.effort,
    permissionMode: source.permissionMode,
    autoCompact: source.autoCompact,
  });
  ctx.state.putConversation(conversation, true);
  copyInto(ctx, log, stored, id, source.title);
  const last = ctx.sim.sessions.log(id).messages.at(-1)?.message;
  const seq = ctx.state.putConversation({
    ...ctx.state.conversation(id),
    ...(last ? { lastMessageId: last.id, lastMessageAt: last.createdAt } : {}),
  });
  return result(ctx.state.conversation(id), seq);
}

/** The fork's first session: the source's messages up to the point, under new ids, then a notice. */
function copyInto(
  ctx: MockContext,
  source: ConversationLog,
  point: StoredMessage,
  conversationId: string,
  sourceTitle: string,
): void {
  const sessions = ctx.sim.sessions;
  const log = sessions.log(conversationId);
  // The log was opened as a new session; a fork's first session says it copies (L06 §5.6).
  log.events = [];
  log.reason = 'fork';
  if (source.tainted.has(point.sessionId)) log.tainted.add(log.sessionId);
  sessions.append(
    log,
    'session.opened',
    {
      reason: 'fork',
      seed: 'copy',
      copiedFrom: {
        conversationId: source.conversationId,
        sessionId: point.sessionId,
        upToSeq: point.createdSeq,
      },
    },
    null,
  );
  const remap = new Map<string, MessageEntity['id']>();
  const parents = ancestry(source, point.sessionId);
  for (const row of source.messages) {
    if (!parents.has(row.sessionId) || row.ord > point.ord || !copyable(row)) continue;
    const { reactions, replyToId, blocks, ...rest } = row.message;
    const added = sessions.addMessage(
      log,
      row.message.author,
      // A request still waiting stays with the source: answering it there is what counts.
      blocks.filter((block) => !isOpenRequest(block)),
      {
        createdAt: rest.createdAt,
        ...(reactions ? { reactions } : {}),
        ...(replyToId && remap.has(replyToId) ? { replyToId: remap.get(replyToId) } : {}),
        ...(rest.notice ? { notice: rest.notice } : {}),
        ...(rest.attachments ? { attachments: rest.attachments } : {}),
      },
    );
    remap.set(row.message.id, added.id);
    preserveFiles(ctx, added);
  }
  sessions.addMessage(log, { kind: 'system' }, [], {
    notice: { kind: 'run', key: 'run.notice.forked_from', params: { title: sourceTitle } },
  });
}

function preserveFiles(ctx: MockContext, message: MessageEntity) {
  for (const file of message.attachments ?? []) {
    if (file.blobId) ctx.state.files.blobs.get(file.blobId)?.owners.add(message.id);
  }
}

function isOpenRequest(block: MessageEntity['blocks'][number]): boolean {
  if (block.type === 'decision') return block.resolvedOptionId === undefined;
  if (block.type === 'form') return !block.submitted;
  return false;
}

function rewindTarget(input: Record<string, unknown>, ctx: MockContext) {
  const conversationId = str(input, 'conversationId');
  const { log, stored } = ctx.sim.sessions.find(str(input, 'toMessageId'));
  if (log.reason === 'import') fail('conversation.read_only');
  const target = stored.message;
  const parents = ancestry(log);
  if (
    log.conversationId !== conversationId ||
    !parents.has(stored.sessionId) ||
    target.author.kind !== 'user' ||
    target.branch === 'rewound' ||
    target.status === 'deleted'
  )
    fail('rewind.invalid_point', target.id);
  if (log.runs.some((run) => !isTerminal(run))) fail('conversation.busy', conversationId);
  // The demo keeps no file checkpoints: restoring files is not offered (L06 §5.13).
  if (input.files === 'restore') fail('rewind.no_checkpoint', target.id);
  return { log, stored, target, parents, conversationId };
}

/** `sessions.rewind` (L06 §5.6): messages from the target on fold away; its text comes back. */
export function rewind(input: Record<string, unknown>, ctx: MockContext) {
  const { log, stored, target, parents, conversationId } = rewindTarget(input, ctx);
  // The files are on the host.
  ctx.sim.mirrors.requireLink(conversationId);
  const sessions = ctx.sim.sessions;
  const folded = log.messages.filter(
    (row) =>
      parents.has(row.sessionId) && row.ord >= stored.ord && row.message.branch !== 'rewound',
  );
  for (const sessionId of new Set(folded.map((row) => row.sessionId)))
    sessions.append(log, 'messages.rewound', { fromOrd: stored.ord }, null, sessionId);
  for (const row of folded) row.message = { ...row.message, branch: 'rewound' };
  const next = switchSession(ctx, log, stored);
  const text = textOf(target);
  const last = log.messages.findLast(
    (row) => parents.has(row.sessionId) && row.message.branch !== 'rewound',
  )?.message;
  ctx.state.putConversation({
    ...ctx.state.conversation(conversationId),
    preview: last ? textOf(last).slice(0, 140) : '',
    lastMessageId: last?.id ?? null,
    lastMessageAt: last?.createdAt ?? null,
  });
  return result(
    { sessionId: next, restoredPaths: [], skippedPaths: [], composerText: text.trim() },
    sessions.touch(log),
  );
}

export function textOf(message: MessageEntity): string {
  return message.blocks.map((block) => (block.type === 'text' ? block.markdown : '')).join('\n');
}

export const branchHandlers: MockHandlers = {
  'conversations.fork': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'conversations.fork', () => fork(input, ctx)),
  'sessions.rewind': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'sessions.rewind', () => rewind(input, ctx)),
};
