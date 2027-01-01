import { defineAccessFor, defineTopics, type ProcedureMeta } from '../procedure-meta';
import { entityTopic } from '../topics';
import type { SwitchModelInput } from './runs';
import type { RewindInput } from './sessions';

/**
 * Metadata of the L06 M3 procedures (`messages.*`, `sessions.*`, `runs.*`, `queue.continue`,
 * `conversations.fork/switchModel/export`). Scopes (L24 §5.6): reads `read`, everything that
 * writes to a conversation or steers a run `chat`. Every query of a conversation depends on its
 * entity topic, which L06 §5.10 invalidates on message and run changes; run lists depend on
 * `conversations` (no `run:` topic exists, L01 §5.8).
 */

const SINCE = '0.4';
const SMALL_INPUT = 4_096;

/** `conversation:<id>`, or the `conversations` collection when the input names none. */
function conversationTopic(input: { conversationId?: unknown }): readonly string[] {
  const id = input.conversationId;
  return typeof id === 'string' && id.startsWith('cnv_')
    ? [entityTopic('conversation', id)]
    : ['conversations'];
}

const read = { kind: 'query', access: 'remote-allowed', scope: 'read', since: SINCE } as const;
const chat = { kind: 'command', access: 'remote-allowed', scope: 'chat', since: SINCE } as const;
const local = { kind: 'command', access: 'local-only', since: SINCE } as const;

/** L06 §3.2: restoring files from a device needs an approval (M10; refused until then, Q7). */
export const rewindAccessFor = defineAccessFor<RewindInput>((input) =>
  input.files === 'restore' ? 'remote-with-approval' : 'remote-allowed',
);

/**
 * What the owner's `loadForAccess` returns for `conversations.switchModel`: the provider connection
 * of the model in force now (`null` when unknown). Undefined when the conversation does not exist.
 */
export interface SwitchModelAccessRow {
  modelConnectionId: string | null;
}

/**
 * L04 §5.9 / §7: a switch to another connection is a crossing hop and waits for a `remote_call`
 * approval from a device; without a stored row it fails closed.
 */
export const switchModelAccessFor = defineAccessFor<
  SwitchModelInput,
  SwitchModelAccessRow | undefined
>((input, stored) =>
  !stored ||
  stored.modelConnectionId === null ||
  stored.modelConnectionId !== input.providerConnectionId
    ? 'remote-with-approval'
    : 'remote-allowed',
);

export const sessionsMeta = {
  'messages.list': { ...read, topics: defineTopics(conversationTopic) },
  'messages.around': { ...read, topics: defineTopics(conversationTopic) },
  /** FTS over up to 100k messages: a read-worker candidate (Q15). */
  'messages.search': { ...read, heavy: true, topics: defineTopics(conversationTopic) },
  'messages.versions': { ...read, topics: () => ['conversations'] },
  'messages.react': { ...chat, idempotent: true, maxInputBytes: SMALL_INPUT },
  'messages.delete': { ...chat, idempotent: true, maxInputBytes: SMALL_INPUT },
  'sessions.list': { ...read, topics: defineTopics(conversationTopic) },
  /** 100,000 chars of text (≤ 400 KB UTF-8) plus ids. */
  'sessions.send': { ...chat, idempotent: true, maxInputBytes: 450_000 },
  'sessions.clear': { ...chat, maxInputBytes: SMALL_INPUT },
  'sessions.rewind': { ...chat, accessFor: rewindAccessFor, maxInputBytes: SMALL_INPUT },
  'sessions.rebuildProjection': { ...local, idempotent: true, timeoutMs: 120_000 },
  'sessions.events': { kind: 'stream', access: 'remote-allowed', scope: 'read', since: SINCE },
  'runs.get': { ...read, topics: () => ['conversations'] },
  'runs.listActive': { ...read, topics: () => ['conversations', 'agents'] },
  'runs.liveFacts': { ...read, topics: () => ['conversations', 'agents'] },
  /** A stop is always allowed: it only narrows (L02 §5.12). */
  'runs.stop': {
    ...chat,
    idempotent: true,
    allowedWhileDraining: true,
    allowedAtCriticalDisk: true,
    maxInputBytes: SMALL_INPUT,
  },
  'runs.pause': {
    ...chat,
    idempotent: true,
    allowedAtCriticalDisk: true,
    maxInputBytes: SMALL_INPUT,
  },
  'runs.resume': { ...chat, maxInputBytes: SMALL_INPUT },
  'runs.promote': { ...chat, maxInputBytes: SMALL_INPUT },
  'runs.removeQueued': { ...chat, idempotent: true, maxInputBytes: SMALL_INPUT },
  'runs.retry': { ...chat, maxInputBytes: SMALL_INPUT },
  'queue.continue': { ...chat, idempotent: true, maxInputBytes: SMALL_INPUT },
  'conversations.fork': { ...chat, maxInputBytes: SMALL_INPUT },
  'conversations.switchModel': {
    ...chat,
    accessFor: switchModelAccessFor,
    maxInputBytes: SMALL_INPUT,
  },
  'conversations.export': { ...local, timeoutMs: 60_000 },
} as const satisfies Record<string, ProcedureMeta>;
