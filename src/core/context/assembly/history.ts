import type { ContextCategoryId } from '@koda/contracts/entities/context';
import type { ContextRun, Envelope, HistoryEntry, HistoryToolCall } from '../ports';
import * as T from '../prompts/templates';
import type {
  AssistantPromptMessage,
  PromptMessage,
  UserPart,
  ToolPromptMessage,
  ToolResultPart,
} from './prompt';

/**
 * Section 12 (and the current turn's message) of L07 §5.1: the session's messages as provider
 * messages. Excluded: `deleted`, `superseded` and `rewound` messages (L06). Reasoning from another
 * provider is dropped. Every tool call is paired with a result (no call is ever sent unpaired):
 * an `unknown` call gets the fixed "outcome unknown" text, a resolved one the resolution's
 * synthetic result (L06 §5.5, §6.2; AC 38). A run's frozen turn context is replayed verbatim in
 * its triggering message (§5.1.1 item 3); a missing blob leaves a one-line marker (§6).
 */

function replayId(call: HistoryToolCall) {
  return call.toolName === 'web_search' ? call.stepId : (call.providerCallId ?? call.stepId);
}

export type TurnOf = (runId: string) => string | 'missing' | null;

function visible(call: HistoryToolCall, scope: HistoryInput['scope']) {
  const origin = call.searchOrigin;
  return (
    origin === undefined ||
    (origin !== null &&
      origin.sessionId === scope.sessionId &&
      origin.agentId === scope.agentId &&
      origin.modelId === scope.modelId)
  );
}

export interface HistoryInput {
  scope: Pick<ContextRun, 'sessionId' | 'agentId' | 'modelId'>;
  entries: readonly HistoryEntry[];
  /** The run being assembled: its triggering message gets `currentTurn`. */
  currentRunId: string;
  currentInputMessageId: string | null;
  currentTurn: string;
  /** Frozen turn text of an earlier run, `missing` when its blob is gone, null when none. */
  turnOf: TurnOf;
  providerBrand: string;
  envelope: Envelope;
  /** Raw o200k count of one text, through the caches. */
  count: (text: string, messageId?: string) => number;
}

export interface HistoryOutput {
  messages: PromptMessage[];
  /** Raw counts per category of section 12 (history) and section 13 (the current turn). */
  categories: Partial<Record<ContextCategoryId, number>>;
  /** Index in `messages` of the message carrying the current turn context. */
  turnIndex: number;
}

const FILE_TOOLS = new Set(['read_file', 'list_files', 'search_files']);
const CATEGORY_OF_TOOL: Readonly<Record<string, ContextCategoryId>> = {
  load_skill: 'skills',
  knowledge_search: 'knowledge',
  memory_search: 'memory',
};

function toolCategory(name: string): ContextCategoryId {
  if (FILE_TOOLS.has(name)) return 'files';
  return CATEGORY_OF_TOOL[name] ?? 'messages';
}

/** The text a call's result sends (never empty, never unpaired). */
export function resultTextOf(call: HistoryToolCall): { text: string; error: boolean } {
  if (call.status === 'unknown') {
    return {
      text: call.resolution ? T.RESOLVED_RESULT[call.resolution] : T.OUTCOME_UNKNOWN_RESULT,
      error: false,
    };
  }
  if (call.resolution !== null) return { text: T.RESOLVED_RESULT[call.resolution], error: false };
  if (call.modelResult !== null) {
    return { text: call.modelResult, error: call.status !== 'done' };
  }
  return { text: T.NO_RESULT[call.status], error: true };
}

// Buffer.toJSON would expand the media before inspection can hash it.
function mediaView(bytes: Uint8Array) {
  return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}
function modelPart(part: UserPart): UserPart {
  if (part.type === 'file') return { ...part, data: mediaView(part.data) };
  if (part.type === 'image') return { ...part, image: mediaView(part.image) };
  return part;
}

export function convertHistory(input: HistoryInput): HistoryOutput {
  const messages: PromptMessage[] = [];
  const categories: Partial<Record<ContextCategoryId, number>> = {};
  const add = (id: ContextCategoryId, n: number) => {
    categories[id] = (categories[id] ?? 0) + n;
  };
  let turnIndex = -1;

  for (const entry of input.entries) {
    if (entry.branch === 'rewound' || entry.status === 'deleted' || entry.status === 'superseded') {
      continue;
    }
    if (entry.kind === 'user') {
      const parts: UserPart[] = [];
      let text = entry.authorLabel ? `[${entry.authorLabel}]: ${entry.text}` : entry.text;
      if (entry.deliveredBy?.taint === 'tainted') {
        text = input.envelope.wrap(`run:${entry.deliveredBy.runId}`, text);
      }
      parts.push({ type: 'text', text });
      add('messages', input.count(text, entry.messageId));
      for (const a of entry.attachments ?? []) {
        parts.push(modelPart(a.part));
        add('files', a.tokens);
      }
      const isCurrent =
        entry.triggeredRunId === input.currentRunId ||
        (input.currentInputMessageId !== null && entry.messageId === input.currentInputMessageId);
      if (isCurrent) {
        parts.push({ type: 'text', text: input.currentTurn });
        add('messages', input.count(input.currentTurn));
        turnIndex = messages.length;
      } else if (entry.triggeredRunId !== null) {
        const turn = input.turnOf(entry.triggeredRunId);
        if (turn !== null) {
          const replay = turn === 'missing' ? T.TURN_CONTEXT_UNAVAILABLE : turn;
          parts.push({ type: 'text', text: replay });
          add('messages', input.count(replay));
        }
      }
      messages.push({ role: 'user', content: parts });
      continue;
    }
    const content: AssistantPromptMessage['content'] = [];
    if (entry.reasoning && entry.reasoning.providerBrand === input.providerBrand) {
      content.push({ type: 'reasoning', text: entry.reasoning.text });
      add('messages', input.count(entry.reasoning.text));
    }
    if (entry.text.length > 0) {
      content.push({ type: 'text', text: entry.text });
      // By content, never by message id (adv-m3 renderer #4): an agent message grows while its
      // run streams and is sent as one entry per model step, so its id names no fixed text.
      add('messages', input.count(entry.text));
    }
    const results: ToolResultPart[] = [];
    for (const call of entry.toolCalls.filter((c) => visible(c, input.scope))) {
      const id = replayId(call);
      const argsText = JSON.stringify(call.args ?? {});
      content.push({
        type: 'tool-call',
        toolCallId: id,
        toolName: call.toolName,
        input: call.args ?? {},
      });
      add('messages', input.count(`${call.toolName}${argsText}`));
      const result = resultTextOf(call);
      results.push({
        type: 'tool-result',
        toolCallId: id,
        toolName: call.toolName,
        output: call.image
          ? {
              type: 'content',
              value: [
                { type: 'text', text: result.text },
                {
                  type: 'file',
                  mediaType: call.image.mediaType,
                  data: { type: 'data', data: mediaView(call.image.bytes) },
                },
              ],
            }
          : { type: result.error ? 'error-text' : 'text', value: result.text },
      });
      if (call.image) add('files', call.image.tokens);
      add(toolCategory(call.toolName), input.count(result.text));
    }
    if (content.length === 0) continue;
    messages.push({ role: 'assistant', content });
    if (results.length > 0) {
      const tool: ToolPromptMessage = { role: 'tool', content: results };
      messages.push(tool);
    }
  }

  if (turnIndex === -1) {
    // A run with no triggering user message (routine, automation; §5.1.1 item 4).
    turnIndex = messages.length;
    messages.push({ role: 'user', content: [{ type: 'text', text: input.currentTurn }] });
    add('messages', input.count(input.currentTurn));
  }
  return { messages, categories, turnIndex };
}
