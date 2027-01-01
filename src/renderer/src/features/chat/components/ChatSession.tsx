import { useCallback, useEffect, useMemo } from 'react';
import { coreEntityId, useStream, type SessionStreamItem, type StreamFrame } from '@/services';
import { useCompactionNotices } from './context/use-compaction-notices';
import { refreshTranscript } from '../store/chat-load';
import { feedChat, flushChat, useChatStore } from '../store/chat-store';

/**
 * Follows `sessions.events` of the open conversation (L06 §3.3, L30 §5.7) and folds the items
 * into the chat store, one batch per animation frame. It resumes from the read point of the page
 * the transcript was loaded from, so nothing is missed or shown twice; a `resync` (the Core lost
 * the cursor) loads the transcript again. Renders nothing.
 */
export function ChatSession({ conversationId }: { conversationId: string }) {
  const asOf = useChatStore((state) => state.chats[conversationId]?.asOf);
  const input = useMemo(
    () => ({
      conversationId: coreEntityId('cnv', conversationId) as `cnv_${string}`,
      ...(asOf ? { after: asOf } : {}),
    }),
    [conversationId, asOf],
  );

  const notify = useCompactionNotices();
  const onFrame = useCallback(
    (frame: StreamFrame) => {
      if (frame.type === 'items') {
        const items = frame.items as SessionStreamItem[];
        const switched = items.findLast((item) => item.kind === 'session.switched');
        if (switched) return refreshTranscript(conversationId, switched.toSessionId);
        notify(items);
        feedChat(conversationId, items);
        return;
      }
      if (frame.type !== 'resync') return;
      // The stream restarts from the Core's head: what was missed is read again.
      return refreshTranscript(conversationId);
    },
    [conversationId, notify],
  );

  useStream('sessions.events', input, onFrame);
  // What is queued for the next frame is applied before the screen goes away.
  useEffect(() => () => flushChat(conversationId), [conversationId]);
  return null;
}
