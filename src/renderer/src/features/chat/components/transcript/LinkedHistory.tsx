import { useEffect, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useSearchParams } from 'react-router';
import { Button, ComingSoon, ScrollArea, Spinner } from '@/design-system/primitives';
import { chatRoute, coreEntityId, useQuery } from '@/services';
import { useReducedMotion } from '@/shared/preferences';
import { ChatContext, useChat } from '../chat-context';
import { ImageTaintContext } from '../blocks/media/RemoteImage';
import { PAGE_SIZE, revealMessage, useChatStore } from '../model';
import { HistoryPage, visibleMessages } from './PreviousSessions';
import { TranscriptRows } from './TranscriptRows';

type LinkProps = { children: ReactNode };
type Target = LinkProps & { conversationId: `cnv_${string}` };

function BackToChat() {
  const { t } = useTranslation('chat');
  const [, setParams] = useSearchParams();
  return (
    <Button size="sm" variant="ghost" onClick={() => setParams({}, { replace: true })}>
      {t('transcript.back')}
    </Button>
  );
}

function MissingLink({ children }: LinkProps) {
  const { t } = useTranslation('chat');
  return (
    <>
      <div
        role="status"
        className="flex items-center justify-between gap-3 border-b border-line px-4 py-2 text-sm text-fg-muted"
      >
        <span>{t('transcript.historyNotFound')}</span>
        <BackToChat />
      </div>
      {children}
    </>
  );
}

function ReadOnlyHistory({ children }: LinkProps) {
  const { t } = useTranslation('chat');
  const chat = useChat();
  return (
    <ChatContext value={{ ...chat, readOnly: true }}>
      <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-2">
        <span className="truncate text-sm text-fg-muted">
          {t('transcript.readOnly', { name: chat.conversation.title })}
        </span>
        <BackToChat />
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <div role="log" className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-6 pt-2 pb-10">
          <ImageTaintContext value="unknown">{children}</ImageTaintContext>
        </div>
      </ScrollArea>
    </ChatContext>
  );
}

function LinkedSession({
  conversationId,
  sessionId,
  children,
}: Target & { sessionId: `ses_${string}` }) {
  const { t } = useTranslation('chat');
  const page = useQuery('messages.list', { conversationId, sessionId, limit: PAGE_SIZE });
  if (page.error?.code === 'session.not_found') return <MissingLink>{children}</MissingLink>;
  return (
    <ReadOnlyHistory>
      {page.status === 'error' || page.status === 'unavailable' ? (
        <ComingSoon errorKey={page.error?.code} onRetry={page.refetch} />
      ) : page.data ? (
        <HistoryPage row={{ id: sessionId, conversationId }} page={page.data} />
      ) : (
        <Spinner aria-label={t('transcript.historyLoading')} />
      )}
    </ReadOnlyHistory>
  );
}

/** An excerpt outside the loaded page must never replace the live stream's cursor or its draft. */
function LinkedMessage({
  conversationId,
  messageId,
  children,
}: Target & { messageId: `msg_${string}` }) {
  const { conversation } = useChat();
  const { key } = useLocation();
  const reduced = useReducedMotion();
  const current = useChatStore((state) =>
    state.chats[conversation.id]?.messages.some((message) => message.id === messageId),
  );
  const page = useQuery(
    'messages.around',
    { conversationId, messageId },
    { select: visibleMessages },
  );
  const found = page.data?.some((message) => message.id === messageId);

  useEffect(() => {
    if (!found) return;
    const frame = requestAnimationFrame(() => revealMessage(messageId, reduced));
    return () => cancelAnimationFrame(frame);
  }, [current, found, key, messageId, reduced]);

  if (page.error?.code === 'message.not_found' || found === false)
    return <MissingLink>{children}</MissingLink>;
  if (page.status === 'error' || page.status === 'unavailable')
    return (
      <ReadOnlyHistory>
        <ComingSoon errorKey={page.error?.code} onRetry={page.refetch} />
      </ReadOnlyHistory>
    );
  if (current || !page.data) return children;
  return (
    <ReadOnlyHistory>
      <TranscriptRows messages={page.data} expanded />
    </ReadOnlyHistory>
  );
}

export function LinkedHistory({ children }: LinkProps) {
  const { conversation } = useChat();
  const { search } = useLocation();
  const [params] = useSearchParams();
  const sessionId = params.get('session');
  const messageId = params.get('message');
  if (sessionId === null && messageId === null) return children;
  const conversationId = coreEntityId('cnv', conversation.id) as `cnv_${string}`;
  if (!chatRoute(`koda://chat/${conversationId}${search}`))
    return <MissingLink>{children}</MissingLink>;
  if (sessionId !== null)
    return (
      <LinkedSession
        key={sessionId}
        conversationId={conversationId}
        sessionId={sessionId as `ses_${string}`}
      >
        {children}
      </LinkedSession>
    );
  return (
    <LinkedMessage conversationId={conversationId} messageId={messageId as `msg_${string}`}>
      {children}
    </LinkedMessage>
  );
}
