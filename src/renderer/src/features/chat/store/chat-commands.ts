import type { AutoCompactSetting, ComposerSettings, Model } from '@/domain';
import {
  coreEntityId,
  coreModelId,
  coreProviderId,
  legacyModelId,
  prefetch,
  errorCode,
  errorParams,
  runCommand,
} from '@/services';
import { flushHeldAnswers } from '@/shared/lib/deferred-answers';
import { refreshTranscript } from './chat-load';
import { useChatStore } from './chat-store';
import type { Delivery, OutgoingMessage } from './chat-types';

/**
 * Everything a person does in a chat goes to the Core as one command (L30 §5.4, L06 §3.2). The
 * transcript changes through `sessions.events`, never by these calls' return values, so a screen
 * and the Core cannot disagree. Failures reach the person as a toast from the data layer; each
 * function resolves `undefined` instead of rejecting so a button handler needs no catch.
 */

type ConversationId = `cnv_${string}`;
type RunId = `run_${string}`;
type MessageId = `msg_${string}`;

const conversation = (id: string) => coreEntityId('cnv', id) as ConversationId;

async function attempt<T>(call: () => Promise<T>): Promise<T | undefined> {
  try {
    return await call();
  } catch (error) {
    if (errorCode(error) !== undefined) return undefined;
    throw error;
  }
}

export interface Sent {
  messageId: string;
  runId: string;
  disposition: 'started' | 'queued' | 'steered' | 'queued_no_steer';
}

/** `sessions.send`: Enter queues behind a running reply, ⌘↵ steers it (L06 §5.3 rule 3). */
export function sendMessage(
  id: string,
  outgoing: OutgoingMessage,
  delivery: Delivery = 'queue',
): Promise<Sent | undefined> {
  return attempt(async () => {
    // An answer still inside its undo window goes first: the message may depend on it (§5.11.1).
    await flushHeldAnswers();
    const bringIn = (outgoing.bringIn ?? []).map((agent) => coreEntityId('agt', agent));
    const sent = await runCommand('sessions.send', {
      conversationId: conversation(id),
      text: outgoing.text.trim(),
      uploadIds: outgoing.uploadIds ?? [],
      ...(outgoing.waveforms?.length ? { waveforms: outgoing.waveforms } : {}),
      ...(outgoing.transcriptions?.length ? { transcriptions: outgoing.transcriptions } : {}),
      delivery,
      ...(outgoing.replyToId ? { replyToId: outgoing.replyToId as MessageId } : {}),
      ...(bringIn.length > 0 ? { bringIn: bringIn as `agt_${string}`[] } : {}),
    });
    return sent;
  });
}

/** `runs.stop` of the conversation's head run (Stop button, Esc). */
export const stopRun = (id: string) =>
  attempt(() => runCommand('runs.stop', { conversationId: conversation(id) }));

const byRun =
  (path: 'runs.pause' | 'runs.resume' | 'runs.promote' | 'runs.removeQueued') => (runId: string) =>
    attempt(() => runCommand(path, { runId: runId as RunId }));

export const pauseRun = byRun('runs.pause');
export const resumeRun = byRun('runs.resume');
/** "Send now": a queued run steers the head, or moves to second place (L06 §5.3 rule 7). */
export const promoteRun = byRun('runs.promote');
export const removeQueuedRun = byRun('runs.removeQueued');

/** Regenerates an agent message: the run that wrote it runs again (L06 §5.7). */
export const retryMessage = (messageId: string) =>
  attempt(() => runCommand('runs.retry', { messageId: messageId as MessageId }));

/** Says once more what the host did not take (L24b §5.24). There is no answer yet to retry. */
export const retryRefused = (runId: string) =>
  attempt(() => runCommand('runs.retry', { runId: runId as RunId }));

/** "Continue" on a copy that was cut from its host (L24b §5.16). */
export const reattachMirror = (id: string) =>
  attempt(() => runCommand('hosts.reattachMirror', { conversationId: conversation(id) }));

/** An expired approval: ask again (the run queues), or go on without the call (L09 §5.8 item 6). */
export const retryApproval = (approvalId: string) =>
  attempt(() => runCommand('approvals.retry', { approvalId: approvalId as `apr_${string}` }));
export const continueWithout = (approvalId: string) =>
  attempt(() =>
    runCommand('approvals.continueWithout', { approvalId: approvalId as `apr_${string}` }),
  );

/** After a failed run the queue waits; this sends the next run (L06 §5.3 rule 4). */
export const continueQueue = (id: string) =>
  attempt(() => runCommand('queue.continue', { conversationId: conversation(id) }));

export const reactTo = (messageId: string, emoji: string, on: boolean) =>
  attempt(() => runCommand('messages.react', { messageId: messageId as MessageId, emoji, on }));

export const deleteMessage = (messageId: string) =>
  attempt(() => runCommand('messages.delete', { messageId: messageId as MessageId }));

/** `/clear`: a new session; the transcript stays readable above it. */
export async function clearConversation(id: string): Promise<boolean> {
  const cleared = await attempt(() =>
    runCommand('sessions.clear', { conversationId: conversation(id) }),
  );
  if (cleared) useChatStore.getState().setReplyTo(id, undefined);
  return cleared !== undefined;
}

/** The end of a session or a fork; `stop` ends the work that still goes on (L06 §4.3). */
export const finishConversation = (id: string, stop: boolean) =>
  attempt(() =>
    runCommand('conversations.finish', { id: conversation(id), ...(stop ? { force: true } : {}) }),
  );
export const reopenConversation = (id: string) =>
  attempt(() => runCommand('conversations.reopen', { id: conversation(id) }));
/** Only the person at this computer; the Core refuses while something runs (L06 §3.2). */
export const deleteConversation = (id: string) =>
  attempt(() => runCommand('conversations.delete', { id: conversation(id) }));

/** A new conversation from a message on (L06 §5.6); resolves its id for navigation. */
export async function forkFrom(messageId: string): Promise<string | undefined> {
  const forked = await attempt(() =>
    runCommand('conversations.fork', { fromMessageId: messageId as MessageId }),
  );
  return forked?.id;
}

/**
 * Rewinds the conversation to a message; the file changes are kept or restored (L06 §5.6). The
 * transcript is read again from the new session, and the rewound message's text goes back to the
 * composer (ahead of anything already typed there).
 */
export async function rewindTo(
  id: string,
  messageId: string,
  files: 'restore' | 'keep',
  reviewedDigest?: string,
) {
  const done = await runCommand('sessions.rewind', {
    conversationId: conversation(id),
    toMessageId: messageId as MessageId,
    files,
    ...(files === 'restore' && reviewedDigest
      ? { force: true, expectedConflictDigest: reviewedDigest }
      : {}),
  }).catch((error: unknown) => {
    if (errorCode(error) === undefined) throw error;
    if (errorCode(error) !== 'rewind.conflict') return undefined;
    const { paths, count, shown, digest } = errorParams(error) ?? {};
    if (typeof paths !== 'string' || typeof count !== 'number' || typeof shown !== 'number')
      return undefined;
    const valid = typeof digest === 'string' && /^[0-9a-f]{64}$/.test(digest);
    return { conflict: { paths, count, shown, digest: valid ? digest : undefined } };
  });
  if (!done || 'conflict' in done) return done;
  await refreshTranscript(id, done.sessionId);
  const typed = useChatStore.getState().chats[id]?.draft ?? '';
  const text = [done.composerText, typed].filter((part) => part !== '').join('\n');
  useChatStore.getState().setDraft(id, text);
  return done;
}

export type RestoreConflict = Extract<
  Awaited<ReturnType<typeof rewindTo>>,
  { conflict: unknown }
>['conflict'];

// A runtime handoff or a smaller context window can fail. Keep the original choice until commit.
export async function switchChatModel(
  id: string,
  model: Pick<Model, 'id' | 'providerId'>,
  effort: ComposerSettings['effort'],
) {
  const result = await attempt(() =>
    runCommand('conversations.switchModel', {
      id: conversation(id),
      modelId: coreModelId(model.id) as `prv_${string}:${string}`,
      providerConnectionId: coreProviderId(model.providerId) as `prv_${string}`,
      effort,
    }),
  );
  if (!result) return false;
  const updated = result.conversation;
  if (!updated.modelId || !useChatStore.getState().chats[id]) return false;
  useChatStore
    .getState()
    .setComposer(id, { modelId: legacyModelId(updated.modelId), effort: updated.effort ?? effort });
  // Acknowledgement may precede (or replace) our own window's change-feed delivery.
  const input = { conversationId: conversation(id) };
  const agentId = updated.leadAgentId ?? updated.agentIds[0];
  const sessionId = useChatStore.getState().chats[id]?.asOf?.sessionId;
  const target = agentId && { agentId, ...(sessionId ? { sessionId } : {}) };
  const refresh = result.handoff
    ? refreshTranscript(id)
    : target
      ? prefetch('guardrails.enforcement', target)
      : undefined;
  await Promise.all([
    refresh,
    prefetch('context.usage', input),
    prefetch('chat.slashCommands', input),
  ]);
  return true;
}

/**
 * The composer's effort and permission mode live on the conversation (L06 §2.1): the
 * screen shows the choice at once and the Core keeps it; a refusal puts the old choice back.
 */
export async function updateComposer(
  id: string,
  patch: Partial<Omit<ComposerSettings, 'modelId'>>,
): Promise<void> {
  const store = useChatStore.getState();
  const before = store.chats[id]?.composer;
  store.setComposer(id, patch);
  const saved = await attempt(() =>
    runCommand('conversations.update', {
      id: conversation(id),
      ...(patch.effort ? { effort: patch.effort } : {}),
      ...(patch.permissionMode ? { permissionMode: patch.permissionMode } : {}),
    }),
  );
  if (!saved && before) {
    const current = useChatStore.getState();
    const composer = current.chats[id]?.composer;
    if (composer)
      current.setComposer(id, {
        ...(patch.effort === composer.effort ? { effort: before.effort } : {}),
        ...(patch.permissionMode === composer.permissionMode
          ? { permissionMode: before.permissionMode }
          : {}),
      });
  }
}

/** Pins or unpins the conversation (`conversations.update`, L06 §3.2); `false` when refused. */
export async function setPinned(id: string, pinned: boolean): Promise<boolean> {
  const saved = await attempt(() =>
    runCommand('conversations.update', { id: conversation(id), pinned }),
  );
  return saved !== undefined;
}

/** Writes the conversation as Markdown to the export folder; resolves the file's path. */
export async function exportConversation(id: string): Promise<string | undefined> {
  const exported = await attempt(() =>
    runCommand('conversations.export', { id: conversation(id), format: 'markdown' }),
  );
  return exported?.path;
}

export const compactConversation = (id: string, focus?: string) =>
  attempt(() =>
    runCommand('context.compact', {
      conversationId: conversation(id),
      ...(focus ? { focus } : {}),
    }),
  );

/** Use the shared cache patch so every panel sees the same write and rollback. */
export const updateAutoCompact = (id: string, autoCompact: AutoCompactSetting) =>
  attempt(() =>
    runCommand(
      'conversations.update',
      { id: conversation(id), autoCompact },
      {
        optimistic: () => [
          {
            path: 'context.usage',
            input: { conversationId: conversation(id) },
            update: (previous) =>
              previous && typeof previous === 'object'
                ? { ...previous, autoCompactAt: autoCompact }
                : previous,
          },
        ],
      },
    ),
  );
