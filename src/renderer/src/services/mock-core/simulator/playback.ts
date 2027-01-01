import type { MessageBlockEntity, ToolCallKind } from '@koda/contracts/entities/message-blocks';
import type { KodaErrorCode } from '@koda/contracts/errors';
import type { KeyText } from '@koda/contracts/text';
import type { RunScript, ScriptToolCall } from './scripts';

/** Timings of a scripted run (the values the chat store's simulated agent used). */
export const THINK_MS = 900;
export const TOOL_STEP_MS = 700;
export const TOKEN_MS = 38;
/** How long a finished reply shows `success` before the agent rests (L30 §5.2). */
export const SETTLE_MS = 2_400;

type WorkBlock = Extract<MessageBlockEntity, { type: 'work' }>;
type WorkRow = WorkBlock['calls'][number];

/** One thing a scripted run does; `ms` is the wait before it. */
export type PlaybackAction =
  | { kind: 'script'; ms: number; play: () => PlaybackAction[] }
  | { kind: 'failure'; ms: number; code: KodaErrorCode }
  | { kind: 'credentials'; ms: number; credentialId: string; rejected: boolean }
  | { kind: 'think'; ms: number }
  | { kind: 'turn'; ms: number; index: number; usage: RunScript['turns'][number]['usage'] }
  | { kind: 'tool'; ms: number; name: string; args: Record<string, unknown>; row: WorkRow }
  | { kind: 'tool-done'; ms: number; name: string }
  | { kind: 'text-open'; ms: number }
  | { kind: 'token'; ms: number; text: string }
  | { kind: 'text-close'; ms: number }
  | { kind: 'finish'; ms: number };

/** Splits text into word + following whitespace tokens, or fixed chunks when asked. */
export function tokenize(text: string, chunkSize?: number): string[] {
  if (chunkSize && chunkSize > 0) {
    const chunks: string[] = [];
    for (let i = 0; i < text.length; i += chunkSize) chunks.push(text.slice(i, i + chunkSize));
    return chunks;
  }
  return text.match(/\S+\s*|\s+/g) ?? [];
}

const KINDS: Record<string, { kind: ToolCallKind; label: string; activity: string }> = {
  read_file: { kind: 'read', label: 'tool.label.read', activity: 'reading' },
  search: { kind: 'search', label: 'tool.label.searched', activity: 'searching' },
  write_file: { kind: 'create', label: 'tool.label.created', activity: 'creating' },
  edit_file: { kind: 'edit', label: 'tool.label.edited', activity: 'editing' },
  delete_file: { kind: 'delete', label: 'tool.label.deleted', activity: 'deleting' },
  shell: { kind: 'run', label: 'tool.label.ran', activity: 'running' },
  web_fetch: { kind: 'web', label: 'tool.label.fetched', activity: 'fetching' },
  web_search: { kind: 'web', label: 'tool.label.searched_web', activity: 'searching_web' },
};

/** The target a tool call shows (path, command, query, recipient). */
export function toolTarget(args: Record<string, unknown>): string | undefined {
  for (const key of ['path', 'command', 'query', 'url', 'to']) {
    const value = args[key];
    if (typeof value === 'string' && value.length > 0) return value.slice(0, 512);
  }
  return undefined;
}

/** The `tool.activity.*` key of a running call (L08 §9.2), with its target. */
export function toolActivity(name: string, args: Record<string, unknown>): KeyText {
  const target = toolTarget(args);
  const verb = KINDS[name]?.activity;
  return verb && target
    ? { key: `tool.activity.${verb}`, params: { target } }
    : { key: 'tool.activity.using', params: { tool: name } };
}

let rows = 0;

/** The work-block row of a call (L08 §9.1): `labelKey` is translated by the view mapper. */
export function workRow(call: ScriptToolCall['toolCall']): WorkRow {
  const known = KINDS[call.name];
  const target = toolTarget(call.args);
  rows += 1;
  return {
    id: `call-${rows}`,
    kind: known?.kind ?? 'tool',
    label: call.name,
    labelKey: known?.label ?? 'tool.label.used',
    ...(target ? { target } : {}),
    status: 'running',
  };
}

/**
 * Compiles a script into the actions a run plays: think, then per turn its tool calls (each
 * possibly waiting for an approval) and its text, one token every `TOKEN_MS`. A turn with
 * `when.toolResultFor` plays only after a call of that tool in an earlier turn.
 */
export function compile(script: RunScript): PlaybackAction[] {
  const actions: PlaybackAction[] = [{ kind: 'think', ms: THINK_MS }];
  const called = new Set<string>();
  script.turns.forEach((turn, index) => {
    const needs = turn.when?.toolResultFor;
    if (needs !== undefined && !called.has(needs)) return;
    actions.push(...compileTurn(turn, index, called));
  });
  actions.push({ kind: 'finish', ms: 0 });
  return actions;
}

function toolActions(call: ScriptToolCall['toolCall'], delayMs = 0): PlaybackAction[] {
  return [
    { kind: 'tool', ms: delayMs, name: call.name, args: call.args, row: workRow(call) },
    { kind: 'tool-done', ms: TOOL_STEP_MS, name: call.name },
  ];
}

export function compileDirective(
  name: string,
  followup: PlaybackAction[] = [{ kind: 'finish', ms: 0 }],
): PlaybackAction[] {
  return [{ kind: 'think', ms: THINK_MS }, ...toolActions({ name, args: {} }), ...followup];
}

export function compileTurn(
  turn: RunScript['turns'][number],
  index: number,
  called: Set<string>,
  delayMs = 0,
): PlaybackAction[] {
  const actions: PlaybackAction[] = [];
  actions.push({ kind: 'turn', ms: delayMs, index, usage: turn.usage });
  for (const item of turn.stream) {
    if ('toolCall' in item) {
      called.add(item.toolCall.name);
      actions.push(...toolActions(item.toolCall, item.delayMs));
      continue;
    }
    actions.push({ kind: 'text-open', ms: item.delayMs ?? 0 });
    for (const token of tokenize(item.text, item.chunkSize))
      actions.push({ kind: 'token', ms: item.tokenMs ?? TOKEN_MS, text: token });
    actions.push({ kind: 'text-close', ms: 0 });
  }
  return actions;
}
