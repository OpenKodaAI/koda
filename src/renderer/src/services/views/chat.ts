import type { MessageEntity, SessionCursor } from '@koda/contracts/entities/message';
import type { MessageBlockEntity, WorkChange } from '@koda/contracts/entities/message-blocks';
import { foldWork } from '@koda/contracts/work-rows';
import type { HoldReason, RunState } from '@koda/contracts/entities/session';
import type { SessionStreamItem } from '@koda/contracts/entities/session-events';
import type { Message, MessageBlock, SlashCommand } from '@/domain';
import { legacyEntityId } from '../legacy/fixture-ids';
import type { Translate } from './agents';
import { toolCallView } from './tools';

/**
 * The chat view mapper (L30 §5.3, §5.9 row 13): stored messages as the screens' `Message`, and a
 * pure reducer that folds `sessions.events` items into a conversation's transcript, from which
 * the chat phase is derived (L06 §9). The store applies it; this file never fetches.
 */

export type ChatPhase = 'idle' | 'thinking' | 'working' | 'streaming';

/** What the transcript keeps of one run (L06 §4.1): its state, hold and the message that started it. */
export interface RunTrack {
  state: RunState;
  modelOpen: boolean;
  toolOpen: boolean;
  /** Why a `held` run waits, and until when (L06 §4.2). */
  holdReason?: HoldReason;
  holdUntil?: string;
  /** The error code of a failed run (`run.state_changed.errorCode`). */
  errorCode?: string;
  /** The user message this run answers; while the run is queued it shows in the queue list. */
  inputMessageId?: string;
  /** The members of the channel read the message first, and the ones it concerns answer (L19). */
  listening?: boolean;
  /** True once the run left `queued` for a running state: a run removed while queued never ran. */
  ran?: boolean;
  /** The run has its message in the transcript, still empty or not: nothing else stands for it. */
  replied?: boolean;
}

/** A conversation's transcript as the stream builds it. */
export interface Transcript {
  conversationId: string;
  /** The read point `sessions.events` resumes from (`after`). */
  cursor: SessionCursor | null;
  messages: MessageEntity[];
  runs: Record<string, RunTrack>;
  /** Text blocks receiving deltas, `messageId:index`. */
  streaming: string[];
  /** The queue is paused after a failed run (`queue.paused`, L06 §5.3 rule 4). */
  queuePaused: boolean;
  /**
   * Live output of the running tool steps (`tool.output`, L08 §3.4), by step id: how many
   * characters came in and the last of them. Ephemeral; dropped when the step ends.
   */
  liveOutput: Record<string, LiveOutput>;
  /** Steps whose tool ended, so a late `tool.output` for one of them is ignored (the last 64). */
  endedSteps: string[];
}

export interface LiveOutput {
  /** Characters received so far (the `offset` the next item must carry). */
  length: number;
  /** The last characters, enough for a preview. */
  tail: string;
}

/** How much of a running tool's output the transcript keeps for its row. */
export const LIVE_OUTPUT_TAIL = 4_000;
const ENDED_STEPS_KEPT = 64;

const TERMINAL: ReadonlySet<RunState> = new Set(['completed', 'failed', 'cancelled']);

export function emptyTranscript(
  conversationId: string,
  page?: {
    items: MessageEntity[];
    asOf: SessionCursor;
  },
): Transcript {
  return {
    conversationId,
    cursor: page?.asOf ?? null,
    messages: page?.items ?? [],
    runs: {},
    streaming: [],
    queuePaused: false,
    liveOutput: {},
    endedSteps: [],
  };
}

/** Appends a `tool.output` item: in order, dropping what is already there and what leaves a gap. */
function appendOutput(
  state: Transcript,
  item: Extract<SessionStreamItem, { kind: 'tool.output' }>,
) {
  if (state.endedSteps.includes(item.stepId)) return state;
  const current = state.liveOutput[item.stepId] ?? { length: 0, tail: '' };
  if (item.offset > current.length) return state;
  const fresh = item.text.slice(current.length - item.offset);
  if (fresh.length === 0) return state;
  const next: LiveOutput = {
    length: current.length + fresh.length,
    tail: (current.tail + fresh).slice(-LIVE_OUTPUT_TAIL),
  };
  return { ...state, liveOutput: { ...state.liveOutput, [item.stepId]: next } };
}

/** A tool ended: its live output goes, and the step is remembered as ended. */
function endStep(state: Transcript, stepId: unknown): Transcript {
  if (typeof stepId !== 'string') return state;
  const { [stepId]: _gone, ...rest } = state.liveOutput;
  return {
    ...state,
    liveOutput: rest,
    endedSteps: [...state.endedSteps.filter((id) => id !== stepId), stepId].slice(
      -ENDED_STEPS_KEPT,
    ),
  };
}

function patchMessage(
  state: Transcript,
  id: string,
  patch: (message: MessageEntity) => MessageEntity,
): Transcript {
  return {
    ...state,
    messages: state.messages.map((message) => (message.id === id ? patch(message) : message)),
  };
}

/**
 * What waits for a host stands after everything that is stored (L24b §5.25). A stored message with
 * the id of one that waits takes its place, and keeps the files that the event does not name.
 */
function addMessage(state: Transcript, message: MessageEntity): Transcript {
  const known = state.messages.find((row) => row.id === message.id);
  if (known && !known.pending) return state;
  const rest = state.messages.filter((row) => row !== known);
  const at = rest.findIndex((row) => row.pending);
  const files = known?.attachments ? { attachments: known.attachments } : {};
  rest.splice(at < 0 ? rest.length : at, 0, { ...message, ...files });
  return { ...state, messages: rest };
}

/** The item names all that waits and all that is still to be deleted, so it replaces both. */
function setPending(
  state: Transcript,
  item: Extract<SessionStreamItem, { kind: 'session.pending' }>,
): Transcript {
  const stored = state.messages.filter((row) => !row.pending);
  const known = new Set(stored.map((row) => row.id));
  const waiting = item.messages.filter((row) => !known.has(row.id));
  if (waiting.length === 0 && stored.length === state.messages.length && item.hidden.length === 0)
    return state;
  const next = { ...state, messages: [...stored, ...waiting] };
  return item.hidden.reduce((all, id) => patchMessage(all, id, asDeleted), next);
}

const asDeleted = ({
  reactions: _r,
  attachments: _a,
  ...message
}: MessageEntity): MessageEntity => ({ ...message, blocks: [], status: 'deleted' });

function setBlock(blocks: MessageBlockEntity[], index: number, block: MessageBlockEntity) {
  const next = [...blocks];
  next[index] = block;
  return next;
}

/** L06 §5.2 rule 5: append at the end, trim an overlap, drop a gap. */
function appendDelta(block: MessageBlockEntity | undefined, offset: number, text: string) {
  const current = block?.type === 'text' ? block.markdown : '';
  if (offset > current.length) return undefined;
  return { type: 'text' as const, markdown: current.slice(0, offset) + text };
}

/** Whether a run that the transcript follows has its message in it. */
function replied(state: Transcript, runId: string | null, value: boolean): Transcript {
  return runId && state.runs[runId] ? track(state, runId, { replied: value }) : state;
}

function track(state: Transcript, runId: string | null, patch: Partial<RunTrack>): Transcript {
  if (!runId) return state;
  const run = state.runs[runId] ?? { state: 'queued', modelOpen: false, toolOpen: false };
  return { ...state, runs: { ...state.runs, [runId]: { ...run, ...patch } } };
}

/** A run that is on its way: any state but `queued` and the terminal ones. */
const STARTED: ReadonlySet<RunState> = new Set([
  'running',
  'waiting_approval',
  'waiting_input',
  'paused',
  'held',
  'interrupted',
]);

function applyEvent(state: Transcript, item: Extract<SessionStreamItem, { kind: 'event' }>) {
  const p = item.payload;
  const messageId = typeof p.messageId === 'string' ? p.messageId : '';
  const key = `${messageId}:${String(p.index)}`;
  switch (item.type) {
    case 'message.created': {
      const busy = Object.values(state.runs).some((run) => run.state === 'running');
      const author = p.author as MessageEntity['author'];
      const streaming = busy && author.kind === 'agent';
      const message: MessageEntity = {
        id: messageId as MessageEntity['id'],
        conversationId: state.conversationId as MessageEntity['conversationId'],
        author,
        createdAt: item.at,
        blocks: (p.blocks as MessageBlockEntity[] | undefined) ?? [],
        ...(typeof p.replyToId === 'string'
          ? { replyToId: p.replyToId as MessageEntity['id'] }
          : {}),
        ...(p.notice ? { notice: p.notice as MessageEntity['notice'] } : {}),
        ...(streaming ? { streaming: true, status: 'streaming' as const } : {}),
      };
      const next = addMessage(state, message);
      return author.kind === 'agent' ? replied(next, item.runId, true) : next;
    }
    case 'message.blocks_discarded': {
      const fromIndex = Number(p.fromIndex);
      const next = patchMessage(state, messageId, (m) => ({
        ...m,
        blocks: m.blocks.slice(0, fromIndex),
      }));
      const prefix = messageId + ':';
      const streaming = next.streaming.filter(
        (row) => !row.startsWith(prefix) || Number(row.slice(prefix.length)) < fromIndex,
      );
      return { ...next, streaming };
    }
    case 'message.block_snapshot':
    case 'message.block_updated':
    case 'message.block_closed': {
      const block = p.block as MessageBlockEntity;
      const index = Number(p.index);
      const next = patchMessage(state, messageId, (m) => ({
        ...m,
        blocks: setBlock(m.blocks, index, block),
      }));
      const open = item.type === 'message.block_snapshot' && block.type === 'text';
      const streaming = next.streaming.filter((row) => row !== key);
      return { ...next, streaming: open ? [...streaming, key] : streaming };
    }
    case 'message.work_updated': {
      const index = Number(p.index);
      const change = p as unknown as WorkChange;
      return patchMessage(state, messageId, (m) => ({
        ...m,
        blocks: m.blocks.map((block, at) => (at === index ? foldWork(block, change) : block)),
      }));
    }
    case 'message.completed': {
      const status = p.status as 'complete' | 'stopped' | 'failed' | 'steered';
      const next = patchMessage(state, messageId, ({ streaming: _s, ...m }) => ({
        ...m,
        status: status === 'steered' ? 'complete' : status,
      }));
      const closed = {
        ...next,
        streaming: next.streaming.filter((row) => !row.startsWith(`${messageId}:`)),
      };
      // A steered run goes on in a message of its own, which is not there yet.
      return status === 'steered' ? replied(closed, item.runId, false) : closed;
    }
    case 'message.superseded': {
      // The first version names the group (L06 §5.7).
      const old = state.messages.find((row) => row.id === messageId);
      const versionOf = old?.versionOf ?? (messageId as MessageEntity['id']);
      const next = patchMessage(state, messageId, (m) => ({ ...m, status: 'superseded' }));
      return patchMessage(next, String(p.byMessageId), (m) => ({ ...m, versionOf }));
    }
    case 'message.deleted':
      return patchMessage(state, messageId, asDeleted);
    case 'reaction.set': {
      const emoji = String(p.emoji);
      const on = p.on === true;
      return patchMessage(state, messageId, (m) => {
        const current = m.reactions?.find((row) => row.emoji === emoji);
        const count = (current?.count ?? 0) - (current?.mine ? 1 : 0) + (on ? 1 : 0);
        const rest = (m.reactions ?? []).filter((row) => row.emoji !== emoji);
        return { ...m, reactions: count > 0 ? [...rest, { emoji, count, mine: on }] : rest };
      });
    }
    case 'run.queued':
      return track(state, String(p.runId), {
        state: 'queued',
        ...(typeof p.inputMessageId === 'string' ? { inputMessageId: p.inputMessageId } : {}),
        ...(p.listening === true ? { listening: true } : {}),
      });
    case 'run.state_changed': {
      const to = p.to as RunState;
      const known = state.runs[String(p.runId)];
      return track(state, String(p.runId), {
        state: to,
        holdReason: to === 'held' ? (p.holdReason as HoldReason | undefined) : undefined,
        holdUntil: to === 'held' ? (p.holdUntil as string | undefined) : undefined,
        errorCode: typeof p.errorCode === 'string' ? p.errorCode : known?.errorCode,
        ...(STARTED.has(to) ? { ran: true } : {}),
        ...(TERMINAL.has(to) ? { modelOpen: false, toolOpen: false } : {}),
      });
    }
    case 'queue.paused':
      return { ...state, queuePaused: true };
    case 'queue.continued':
      return { ...state, queuePaused: false };
    case 'step.started':
      return track(state, item.runId, { modelOpen: true });
    case 'step.finished':
      return track(state, item.runId, { modelOpen: false });
    case 'tool.started':
      return track(state, item.runId, { toolOpen: true });
    case 'tool.finished':
    case 'tool.failed':
    case 'tool.denied':
    case 'tool.cancelled':
      return endStep(track(state, item.runId, { toolOpen: false }), p.stepId);
    default:
      return state;
  }
}

/** Folds one `sessions.events` item into the transcript (L06 §5.2, L30 §5.7). */
export function applySessionItem(state: Transcript, item: SessionStreamItem): Transcript {
  switch (item.kind) {
    case 'event': {
      const next = applyEvent(state, item);
      return { ...next, cursor: { sessionId: item.sessionId, seq: item.seq } };
    }
    case 'delta': {
      // Reasoning and arguments are no text of the reply: a row of the `work` block shows them.
      if (item.channel !== 'text') return state;
      const key = `${item.messageId}:${item.blockIndex}`;
      const next = patchMessage(state, item.messageId, (m) => {
        const block = appendDelta(m.blocks[item.blockIndex], item.offset, item.text);
        return block ? { ...m, blocks: setBlock(m.blocks, item.blockIndex, block) } : m;
      });
      return next.streaming.includes(key) ? next : { ...next, streaming: [...next.streaming, key] };
    }
    case 'tool.output':
      return appendOutput(state, item);
    case 'live.snapshot': {
      let next: Transcript = { ...state, cursor: item.asOf, liveOutput: {} };
      for (const run of item.runs)
        next = track(next, run.runId, {
          state: run.state,
          modelOpen: run.openStep === 'model',
          toolOpen: run.openStep === 'tool',
          ...(STARTED.has(run.state) ? { ran: true } : {}),
        });
      for (const block of item.streaming) {
        next = patchMessage(next, block.messageId, (m) => ({
          ...m,
          blocks: setBlock(m.blocks, block.blockIndex, { type: 'text', markdown: block.text }),
        }));
        const key = `${block.messageId}:${block.blockIndex}`;
        if (!next.streaming.includes(key)) next = { ...next, streaming: [...next.streaming, key] };
      }
      return next;
    }
    case 'session.switched':
      return { ...state, cursor: { sessionId: item.toSessionId, seq: 0 } };
    case 'session.pending':
      return setPending(state, item);
    default:
      return state;
  }
}

/**
 * The chat phase from the head run (L06 §9): a tool step → `working`, text streaming →
 * `streaming`, a model step without text → `thinking`, else `idle`.
 */
export function chatPhase(state: Transcript): ChatPhase {
  const head = Object.values(state.runs).find((run) => run.state === 'running');
  if (!head) return 'idle';
  if (head.toolOpen) return 'working';
  if (state.streaming.length > 0) return 'streaming';
  return 'thinking';
}

/** The ids of the runs waiting in the queue (`queue` of the chat store). */
export function queuedRuns(state: Transcript): string[] {
  return Object.entries(state.runs)
    .filter(([, run]) => run.state === 'queued')
    .map(([id]) => id);
}

/** The run in front of the queue: the first one that left `queued` and is not over (L06 §5.3). */
export function headRun(state: Transcript): (RunTrack & { id: string }) | undefined {
  for (const [id, run] of Object.entries(state.runs)) {
    if (run.state !== 'queued' && !TERMINAL.has(run.state)) return { ...run, id };
  }
  return undefined;
}

/**
 * The run whose message the members of the channel read right now. Nothing stands before it, so it
 * is not in the queue for the person: what they wrote is in the chat, and somebody will answer.
 */
export function listeningRun(state: Transcript): string | undefined {
  if (state.queuePaused || headRun(state)) return undefined;
  const [first] = queuedRuns(state);
  return first !== undefined && state.runs[first]?.listening ? first : undefined;
}

/** The user messages that are being answered, or were: a further run for one is no second copy. */
export function heardInputs(state: Transcript): Set<string> {
  const listening = listeningRun(state);
  return new Set(
    Object.entries(state.runs).flatMap(([id, run]) =>
      run.inputMessageId && (run.ran || id === listening) ? [run.inputMessageId] : [],
    ),
  );
}

/**
 * The user messages the transcript does not show: those of runs still waiting in the queue (they
 * sit above the composer), and of runs removed before they ever ran. One that waits for its host
 * stays where it was written, and so does one that another member answers or answered already.
 */
export function hiddenInputs(state: Transcript): Set<string> {
  const hidden = new Set<string>();
  const waiting = new Set<string>([
    ...state.messages.flatMap((row) => (row.pending ? [row.id] : [])),
    ...heardInputs(state),
  ]);
  for (const run of Object.values(state.runs)) {
    if (!run.inputMessageId || waiting.has(run.inputMessageId)) continue;
    if (run.state === 'queued' || (run.state === 'cancelled' && !run.ran))
      hidden.add(run.inputMessageId);
  }
  return hidden;
}

/** A stored message as the screens' `Message`: tool rows labelled, fixture ids on the web. */
export function toMessageView(entity: MessageEntity, translate: Translate): Message {
  const author: Message['author'] =
    entity.author.kind === 'agent'
      ? { kind: 'agent', agentId: legacyEntityId(entity.author.agentId) }
      : entity.author;
  const blocks = entity.blocks.map((block): MessageBlock =>
    block.type === 'work'
      ? { ...block, calls: block.calls.map((call) => toolCallView(call, translate)) }
      : (block as MessageBlock),
  );
  const { author: _author, blocks: _blocks, conversationId, notice, ...rest } = entity;
  return {
    ...rest,
    conversationId: legacyEntityId(conversationId),
    author,
    blocks,
    ...(notice?.kind === 'agent-joined'
      ? { notice: { kind: 'agent-joined', agentId: legacyEntityId(notice.agentId) } }
      : notice
        ? { notice }
        : {}),
  };
}

/** The contract's `/name` commands as the composer's (`name` without the slash). */
export function toSlashCommandView(command: SlashCommand): SlashCommand {
  return { ...command, name: command.name.replace(/^\//, '') };
}
