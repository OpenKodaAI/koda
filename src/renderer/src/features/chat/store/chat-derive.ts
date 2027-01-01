import type { Message } from '@/domain';
import {
  chatPhase,
  headRun,
  heardInputs,
  hiddenInputs,
  legacyEntityId,
  listeningRun,
  queuedRuns,
  toMessageView,
  type MessageEntity,
  type Transcript,
} from '@/services';
import type { Translate } from '@/services/views/agents';
import type { ConversationChat, QueuedMessage } from './chat-types';

type Derived = Pick<
  ConversationChat,
  | 'messages'
  | 'phase'
  | 'activeAgentId'
  | 'streamingId'
  | 'awaiting'
  | 'listening'
  | 'next'
  | 'busy'
  | 'run'
  | 'queue'
  | 'queuePaused'
>;

/** A stored message maps to one view for as long as its entity is the same object. */
const views = new WeakMap<MessageEntity, Message>();

function viewOf(entity: MessageEntity, translate: Translate): Message {
  const known = views.get(entity);
  if (known) return known;
  const view = toMessageView(entity, translate);
  views.set(entity, view);
  return view;
}

/**
 * The running rows of a message show the output the tool has produced so far (`tool.output`,
 * L08 §3.4). A row that is not running keeps what the Core stored; the same message comes back
 * when nothing of it is running, so the cached view stays one object.
 */
function withLiveOutput(view: Message, live: Transcript['liveOutput']): Message {
  let changed = false;
  const blocks = view.blocks.map((block) => {
    if (block.type !== 'work') return block;
    let touched = false;
    const calls = block.calls.map((call) => {
      const tail = call.status === 'running' ? live[call.id]?.tail : undefined;
      if (tail === undefined) return call;
      touched = true;
      return { ...call, output: tail };
    });
    if (!touched) return block;
    changed = true;
    return { ...block, calls };
  });
  return changed ? { ...view, blocks } : view;
}

const textOf = (entity: MessageEntity | undefined) =>
  entity?.blocks.find((block) => block.type === 'text')?.markdown ?? '';

const isStreaming = (entity: MessageEntity) =>
  entity.author.kind === 'agent' && (entity.streaming === true || entity.status === 'streaming');

/** Rows the transcript never shows: deleted messages and the old versions a retry replaced. */
const isShown = (entity: MessageEntity) =>
  entity.status !== 'deleted' && entity.status !== 'superseded';

/**
 * What the screens read, from the stored transcript (L06 §9): the messages as views (the queued
 * ones leave the transcript for the queue list), the phase from the head run, the queue from the
 * queued runs. `agents` maps a run to the agent that answers it (a Core id).
 */
export function deriveChat(
  transcript: Transcript,
  agents: ReadonlyMap<string, string>,
  translate: Translate,
): Derived {
  const hidden = hiddenInputs(transcript);
  const shown = transcript.messages.filter((entity) => isShown(entity) && !hidden.has(entity.id));
  const live = transcript.liveOutput;
  const hasLive = Object.keys(live).length > 0;
  const messages = shown.map((entity) => {
    const base = viewOf(entity, translate);
    return hasLive ? withLiveOutput(base, live) : base;
  });
  const streaming = [...shown].reverse().find(isStreaming);
  const head = headRun(transcript);
  const listening = listeningRun(transcript);
  const heard = heardInputs(transcript);
  const answers = (id: string) => heard.has(transcript.runs[id]?.inputMessageId ?? '');
  const queued = queuedRuns(transcript);
  const queue = queued.flatMap((id): QueuedMessage[] => {
    const input = transcript.runs[id]?.inputMessageId;
    if (answers(id)) return [];
    const entity = input ? transcript.messages.find((row) => row.id === input) : undefined;
    if (!entity || entity.pending) return [];
    return [{ id, text: textOf(entity), attachmentCount: entity.attachments?.length ?? 0 }];
  });
  const phase = chatPhase(transcript);
  const author = streaming?.author;
  const coreAgent =
    (head ? agents.get(head.id) : undefined) ??
    (author?.kind === 'agent' ? author.agentId : undefined);
  return {
    messages,
    phase,
    activeAgentId: phase === 'idle' || !coreAgent ? undefined : legacyEntityId(coreAgent),
    streamingId: phase === 'idle' ? undefined : streaming?.id,
    awaiting: phase === 'thinking' && streaming === undefined && !head?.replied,
    listening: listening !== undefined,
    next: queued.flatMap((id) => {
      const agent = id !== listening && answers(id) ? agents.get(id) : undefined;
      return agent ? [legacyEntityId(agent)] : [];
    }),
    busy: head !== undefined || listening !== undefined,
    run: head
      ? {
          id: head.id,
          state: head.state,
          ...(head.holdReason ? { holdReason: head.holdReason } : {}),
          ...(head.holdUntil ? { holdUntil: head.holdUntil } : {}),
          ...(head.errorCode ? { errorCode: head.errorCode } : {}),
        }
      : undefined,
    queue,
    queuePaused: transcript.queuePaused,
  };
}
