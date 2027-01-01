import { useMemo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Button } from '@/design-system/primitives';
import { coreEntityId, legacyEntityId, useQuery } from '@/services';
import { ChatContext, useChat } from './chat-context';

type Ref = { id: `cnv_${string}` };
const ref = (id: string) => ({ id: coreEntityId('cnv', id) }) as Ref;

/**
 * The conversation of a worker is its record: it opens read-only, with the way back to where it
 * was started (L19 §9). `composer` shows in every other conversation, once it is known to be one.
 */
export function WorkerConversation({
  composer,
  children,
}: {
  composer: ReactNode;
  children: ReactNode;
}) {
  const { t } = useTranslation('chat');
  const chat = useChat();
  const { data, status } = useQuery('conversations.get', ref(chat.conversation.id));
  const row = data?.conversation;
  const worker = row?.origin === 'worker';
  const value = useMemo(() => (worker ? { ...chat, readOnly: true } : chat), [chat, worker]);
  return (
    <ChatContext value={value}>
      {worker ? (
        <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-2">
          <span className="truncate text-sm text-fg-muted">{t('worker.readOnly')}</span>
          {row.parentConversationId ? <BackToOrigin id={row.parentConversationId} /> : null}
        </div>
      ) : null}
      {children}
      {worker || status === 'loading' ? null : composer}
    </ChatContext>
  );
}

function BackToOrigin({ id }: { id: string }) {
  const { t } = useTranslation('chat');
  const parent = useQuery('conversations.get', ref(id)).data?.conversation;
  if (!parent) return null;
  const name = parent.kind === 'channel' ? `#${parent.title}` : parent.title;
  return (
    <Button size="sm" variant="ghost" asChild>
      <Link to={`/chat/${legacyEntityId(parent.id)}`}>
        {name ? t('worker.backTo', { name }) : t('worker.back')}
      </Link>
    </Button>
  );
}
