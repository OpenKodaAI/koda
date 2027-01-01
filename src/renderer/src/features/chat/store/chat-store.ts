import { create } from 'zustand';
import type { ComposerSettings } from '@/domain';
import {
  applySessionItem,
  legacyEntityId,
  readQuery,
  type MessageEntity,
  type SessionStreamItem,
} from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';
import { deriveChat } from './chat-derive';
import { createChatBatcher } from './chat-stream';
import type { ChatSeed, ConversationChat } from './chat-types';
import { forgetRunAgents, runAgents, trackRunAgents } from './run-agents';

export type {
  ChatLoad,
  ChatPhase,
  ChatRun,
  ConversationChat,
  Delivery,
  OutgoingMessage,
  QueuedMessage,
} from './chat-types';

/**
 * The chat screens' state (L30 §5.9 row 13, L06 §9). The messages, the phase, the queue and the
 * head run are the Core's: the transcript is read with `messages.list` and followed with
 * `sessions.events`, and `chat-commands.ts` sends every change as a command. Only what belongs to
 * the screen stays here: the draft, the message being replied to, the composer's choices.
 */
interface ChatState {
  chats: Record<string, ConversationChat>;
  /** Starts (or restarts, after a reload) a conversation from a page of `messages.list`. */
  seed: (conversationId: string, seed: ChatSeed) => void;
  setLoad: (conversationId: string, load: ConversationChat['load']) => void;
  /** Folds stream items into the transcript (the batcher calls it once per frame). */
  applyItems: (conversationId: string, items: readonly SessionStreamItem[]) => void;
  /** Older messages, from `messages.list` `before`: they go in front. */
  prependOlder: (conversationId: string, items: MessageEntity[], nextCursor: number | null) => void;
  setLoadingOlder: (conversationId: string, loading: boolean) => void;
  /** Re-derives the views (a run's agent became known). */
  redrive: (conversationId: string) => void;
  setDraft: (conversationId: string, draft: string) => void;
  setReplyTo: (conversationId: string, messageId: string | undefined) => void;
  setComposer: (conversationId: string, patch: Partial<ComposerSettings>) => void;
}

function sameSession(previous: ConversationChat | undefined, seed: ChatSeed) {
  return previous?.asOf?.sessionId === seed.transcript.cursor?.sessionId ? previous : undefined;
}

const derive = (chat: ConversationChat, transcript = chat.transcript) =>
  deriveChat(transcript, runAgents, translateMessage);

export const useChatStore = create<ChatState>()((set, get) => {
  const patchChat = (id: string, patch: (chat: ConversationChat) => Partial<ConversationChat>) =>
    set((state) => {
      const chat = state.chats[id];
      if (!chat) return state;
      return { chats: { ...state.chats, [id]: { ...chat, ...patch(chat) } } };
    });

  // The event log never carries upload handles. A receipt belongs to the committed message.
  async function loadFiles(id: string, sessionId: string, messageId: MessageEntity['id']) {
    const initial = get().chats[id];
    if (!initial || initial.transcript.cursor?.sessionId !== sessionId) return;
    const conversationId = initial.coreId as MessageEntity['conversationId'];
    const page = await readQuery('messages.around', {
      conversationId,
      messageId,
      before: 0,
      after: 0,
    }).catch(() => undefined);
    const row = page?.items.find((m) => m.id === messageId && m.conversationId === conversationId);
    if (!row?.attachments?.length || row.status === 'deleted' || row.author.kind !== 'user') return;
    patchChat(id, (chat) => {
      if (chat.coreId !== conversationId || chat.transcript.cursor?.sessionId !== sessionId)
        return {};
      const target = chat.transcript.messages.find((m) => m.id === messageId);
      if (
        !target ||
        target.status === 'deleted' ||
        target.status === 'superseded' ||
        target.author.kind !== 'user'
      )
        return {};
      const messages = chat.transcript.messages.map((m) =>
        m === target ? { ...m, attachments: row.attachments } : m,
      );
      const transcript = { ...chat.transcript, messages };
      return { transcript, ...derive(chat, transcript) };
    });
  }

  return {
    chats: {},

    seed: (id, seed) =>
      set((state) => {
        const previous = state.chats[id];
        const current = sameSession(previous, seed);
        const derived = deriveChat(seed.transcript, runAgents, translateMessage);
        const chat: ConversationChat = {
          ...derived,
          transcript: seed.transcript,
          load: 'ready',
          coreId: seed.coreId,
          asOf: seed.transcript.cursor,
          nextCursor: seed.nextCursor,
          loadingOlder: false,
          draft: previous?.draft ?? '',
          replyToId: current?.replyToId,
          composer: seed.composer,
          joined: previous?.joined ?? [],
          queuePaused: seed.queuePaused || derived.queuePaused,
        };
        return { chats: { ...state.chats, [id]: chat } };
      }),

    setLoad: (id, load) => patchChat(id, () => ({ load })),

    applyItems: (id, items) => {
      const chat = get().chats[id];
      if (!chat) return;
      let transcript = chat.transcript;
      let joined = chat.joined;
      const created = new Map<MessageEntity['id'], string>();
      for (const item of items) {
        const previous = transcript;
        transcript = applySessionItem(transcript, item);
        if (item.kind === 'event' && item.type === 'message.created' && transcript !== previous) {
          const messageId = item.payload.messageId;
          const row = transcript.messages.findLast((m) => m.id === messageId);
          if (row?.author.kind === 'user') created.set(row.id, item.sessionId);
        }
        if (item.kind === 'event' && item.type === 'member.joined') {
          const agent = legacyEntityId(String(item.payload.agentId));
          if (!joined.includes(agent)) joined = [...joined, agent];
        }
      }
      patchChat(id, (current) => ({ transcript, joined, ...derive(current, transcript) }));
      for (const [messageId, session] of created) void loadFiles(id, session, messageId);
      trackRunAgents(transcript.runs, () => get().redrive(id));
    },

    prependOlder: (id, items, nextCursor) =>
      patchChat(id, (chat) => {
        const known = new Set(chat.transcript.messages.map((message) => message.id));
        const transcript = {
          ...chat.transcript,
          messages: [...items.filter((row) => !known.has(row.id)), ...chat.transcript.messages],
        };
        const derived = derive(chat, transcript);
        return {
          transcript,
          ...derived,
          nextCursor,
          loadingOlder: false,
        };
      }),

    setLoadingOlder: (id, loadingOlder) => patchChat(id, () => ({ loadingOlder })),

    redrive: (id) => patchChat(id, (chat) => derive(chat)),

    setDraft: (id, draft) => patchChat(id, () => ({ draft })),
    setReplyTo: (id, replyToId) => patchChat(id, () => ({ replyToId })),
    setComposer: (id, patch) =>
      patchChat(id, (chat) => ({ composer: { ...chat.composer, ...patch } })),
  };
});

const batcher = createChatBatcher((id, items) => useChatStore.getState().applyItems(id, items));

/** Queues `sessions.events` items for the next animation frame (L27 B6, B7). */
export const feedChat = batcher.feed;
/** Applies the queued items now (tests, and before a command reads the transcript). */
export const flushChat = batcher.flush;
/** Forgets the queued items of a conversation about to be reloaded. */
export const dropQueuedChat = batcher.drop;

/** Test helper: forget every conversation. */
export function resetChatStore(): void {
  for (const id of Object.keys(useChatStore.getState().chats)) batcher.drop(id);
  forgetRunAgents();
  useChatStore.setState({ chats: {} });
}
