import { CornerUpLeft, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { IconButton } from '@/design-system/primitives';
import { messagePreview } from '../model';
import { useChatStore } from '../model';
import { useChat } from '../chat-context';
import { MentionText } from '../mention/MentionText';

/** "Replying to Nova: …" strip at the top of the composer. */
export function ReplyingTo() {
  const { t } = useTranslation('chat');
  const { conversation, agentById } = useChat();
  const replyToId = useChatStore((state) => state.chats[conversation.id]?.replyToId);
  const original = useChatStore((state) =>
    state.chats[conversation.id]?.messages.find((message) => message.id === replyToId),
  );
  if (!original) return null;
  const name =
    original.author.kind === 'agent'
      ? (agentById(original.author.agentId)?.name ?? '')
      : t('common:you');
  return (
    <div className="flex items-center gap-2 border-b border-line px-3 py-1.5 text-xs">
      <CornerUpLeft strokeWidth={1.75} className="size-3.5 shrink-0 text-fg-muted" />
      <span className="shrink-0 text-fg-muted">{t('composer.replyingTo', { name })}</span>
      <span className="min-w-0 flex-1 truncate text-fg-secondary">
        <MentionText text={messagePreview(original, 100)} />
      </span>
      <IconButton
        label={t('composer.cancelReply')}
        size="sm"
        onClick={() => useChatStore.getState().setReplyTo(conversation.id, undefined)}
      >
        <X strokeWidth={1.75} />
      </IconButton>
    </div>
  );
}
