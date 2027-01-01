import { useEffect, useRef, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { MascotLoader } from '@/design-system/mascots';
import { loadOlder, useChatStore } from '../model';
import { useChat } from '../chat-context';

export interface HistoryStartProps {
  /** The scrolling viewport the top of the transcript is watched in. */
  root: RefObject<HTMLElement | null>;
}

/**
 * The top of the transcript. Scrolled into view it reads the next page of older messages
 * (`messages.list` `before`; the lead's mascot waits with its eyes), then marks the start of the
 * conversation once there are no more. Fixed height: no jump.
 */
export function HistoryStart({ root }: HistoryStartProps) {
  const { t } = useTranslation('chat');
  const { conversation, lead } = useChat();
  const id = conversation.id;
  const marker = useRef<HTMLDivElement>(null);
  const more = useChatStore((state) => (state.chats[id]?.nextCursor ?? null) !== null);
  const loading = useChatStore((state) => state.chats[id]?.loadingOlder ?? false);

  useEffect(() => {
    const element = marker.current;
    if (!element || !more || loading || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) void loadOlder(id);
      },
      { root: root.current },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [id, more, loading, root]);

  return (
    <div ref={marker} className="flex h-10 items-center justify-center">
      {loading ? (
        <MascotLoader variant="inline" spec={lead?.mascot} label={t('transcript.historyLoading')} />
      ) : !more ? (
        <p className="text-xs text-fg-muted">
          {conversation.kind === 'dm' && lead
            ? t('transcript.historyStartDm', { name: lead.name })
            : t('transcript.historyStart')}
        </p>
      ) : null}
    </div>
  );
}
