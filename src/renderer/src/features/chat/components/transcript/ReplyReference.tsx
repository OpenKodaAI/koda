import { CornerUpLeft } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useReducedMotion } from '@/shared/preferences';
import { messagePreview } from '../model';
import { revealMessage } from '../model';
import { useChatStore } from '../model';
import { useChat } from '../chat-context';
import { MentionText } from '../mention/MentionText';

export interface ReplyReferenceProps {
  messageId: string;
}

/** One-line quote of the message being replied to; click scrolls to it and flashes it. */
export function ReplyReference({ messageId }: ReplyReferenceProps) {
  const { t } = useTranslation('chat');
  const { conversation, agentById } = useChat();
  const reduced = useReducedMotion();
  const original = useChatStore((state) =>
    state.chats[conversation.id]?.messages.find((message) => message.id === messageId),
  );
  if (!original) return null;
  const author =
    original.author.kind === 'agent'
      ? (agentById(original.author.agentId)?.name ?? '')
      : t('common:you');

  return (
    <button
      type="button"
      onClick={() => revealMessage(messageId, reduced)}
      className="mb-1 flex max-w-full min-w-0 items-center gap-1.5 rounded-sm text-xs text-fg-muted transition-colors duration-(--duration-fast) hover:text-fg-secondary"
    >
      <CornerUpLeft strokeWidth={1.75} className="size-3 shrink-0" />
      <span className="shrink-0 font-medium">{author}</span>
      <span className="line-clamp-1 text-left break-all">
        {messagePreview(original, 90) ? (
          <MentionText text={messagePreview(original, 90)} />
        ) : (
          t('transcript.attachment')
        )}
      </span>
    </button>
  );
}
