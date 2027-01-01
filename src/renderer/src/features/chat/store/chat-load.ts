import type { ComposerSettings } from '@/domain';
import {
  coreEntityId,
  emptyTranscript,
  legacyModelId,
  prefetch,
  readQuery,
  type RunView,
  type Transcript,
} from '@/services';
import { dropQueuedChat, useChatStore } from './chat-store';

/** L06 §3.1: the first page and each older one. */
export const PAGE_SIZE = 50;

type ConversationId = `cnv_${string}`;

/** The open runs of `conversations.get` as the transcript tracks them. */
function openRuns(runs: readonly RunView[]): Transcript['runs'] {
  const tracked: Transcript['runs'] = {};
  for (const run of runs) {
    tracked[run.id] = {
      state: run.state,
      modelOpen: false,
      toolOpen: false,
      ran: run.state !== 'queued',
      ...(run.holdReason ? { holdReason: run.holdReason } : {}),
      ...(run.holdUntil ? { holdUntil: run.holdUntil } : {}),
      ...(run.inputMessageId ? { inputMessageId: run.inputMessageId } : {}),
      ...(run.listening ? { listening: true } : {}),
    };
  }
  return tracked;
}

/**
 * Opens a conversation (L06 §3.1): the newest page of `messages.list` and the conversation's own
 * settings and open runs. The transcript then follows `sessions.events` from the page's read point
 * (`asOf`), so nothing is missed or shown twice. Rejects with the Core's error.
 */
/** Asks for the newest messages before anybody waits for them. Who reads them tells of an error. */
export function askTranscript(screenId: string): void {
  const conversationId = coreEntityId('cnv', screenId) as ConversationId;
  readQuery('messages.list', { conversationId, limit: PAGE_SIZE }).catch(() => {});
}

export async function loadTranscript(
  screenId: string,
  fallback: ComposerSettings,
  fresh = false,
): Promise<void> {
  const coreId = coreEntityId('cnv', screenId) as ConversationId;
  const start = useChatStore.getState().chats[screenId]?.asOf;
  dropQueuedChat(screenId);
  if (fresh) {
    // session.switched can arrive before the matching change-feed invalidation.
    await Promise.all([
      prefetch('messages.list', { conversationId: coreId, limit: PAGE_SIZE }),
      prefetch('conversations.get', { id: coreId }),
      prefetch('sessions.list', { conversationId: coreId }),
    ]);
  }
  const [page, detail] = await Promise.all([
    readQuery('messages.list', { conversationId: coreId, limit: PAGE_SIZE }),
    readQuery('conversations.get', { id: coreId }),
  ]);
  if (start !== useChatStore.getState().chats[screenId]?.asOf) return;
  const row = detail.conversation;
  const transcript: Transcript = {
    ...emptyTranscript(coreId, page),
    runs: openRuns(detail.runs),
    queuePaused: row.queueState === 'paused_after_failure',
  };
  useChatStore.getState().seed(screenId, {
    coreId,
    transcript,
    composer: {
      modelId: row.modelId ? legacyModelId(row.modelId) : fallback.modelId,
      effort: row.effort ?? fallback.effort,
      permissionMode: row.permissionMode ?? fallback.permissionMode,
    },
    nextCursor: page.nextCursor,
    queuePaused: row.queueState === 'paused_after_failure',
  });
}

const refreshes = new Map<string, { sessionId?: string; promise: Promise<void> }>();

/** Local commands and the same switch on the stream share one authoritative page read. */
export function refreshTranscript(screenId: string, sessionId?: string): Promise<void> {
  const chat = useChatStore.getState().chats[screenId];
  if (!chat || (sessionId && sessionId === chat.asOf?.sessionId)) return Promise.resolve();
  const waiting = refreshes.get(screenId);
  if (waiting && waiting.sessionId === sessionId) return waiting.promise;
  const promise = loadTranscript(screenId, chat.composer, true)
    .catch(() => useChatStore.getState().setLoad(screenId, 'error'))
    .finally(() => {
      if (refreshes.get(screenId)?.promise === promise) refreshes.delete(screenId);
    });
  refreshes.set(screenId, { sessionId, promise });
  return promise;
}

/** Older messages when the top of the transcript is reached (`before` = the page's `nextCursor`). */
export async function loadOlder(screenId: string): Promise<void> {
  const store = useChatStore.getState();
  const chat = store.chats[screenId];
  if (!chat || chat.nextCursor === null || chat.loadingOlder) return;
  store.setLoadingOlder(screenId, true);
  try {
    const page = await readQuery('messages.list', {
      conversationId: chat.coreId as ConversationId,
      before: chat.nextCursor,
      limit: PAGE_SIZE,
    });
    if (chat.asOf !== useChatStore.getState().chats[screenId]?.asOf) return;
    useChatStore.getState().prependOlder(screenId, page.items, page.nextCursor);
  } catch {
    useChatStore.getState().setLoadingOlder(screenId, false);
  }
}
