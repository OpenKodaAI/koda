import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/design-system/primitives';
import { compactConversation } from '../../store/chat-commands';
import { useChat } from '../chat-context';
import { ClearConversationDialog } from './ClearConversationDialog';
import { useConversationContext } from './use-conversation-context';

/** The two ways on from a conversation that is too long for its model (L07 §6). */
export function FreeContext() {
  const { t } = useTranslation('chat');
  const { conversation } = useChat();
  const { data: usage, refetch } = useConversationContext();
  const [sending, setSending] = useState(false);
  const [clearing, setClearing] = useState(false);
  const busy = sending || !!usage?.compacting || !!usage?.pendingCompaction;
  const compact = async () => {
    setSending(true);
    try {
      if (await compactConversation(conversation.id)) await refetch();
    } finally {
      setSending(false);
    }
  };
  return (
    <div className="flex flex-wrap gap-2 pt-1.5">
      {usage?.canCompact ? (
        <Button size="sm" variant="secondary" loading={busy} onClick={() => void compact()}>
          {t('context.compactNow')}
        </Button>
      ) : null}
      <Button size="sm" variant="ghost" onClick={() => setClearing(true)}>
        {t('context.clear')}
      </Button>
      <ClearConversationDialog open={clearing} onOpenChange={setClearing} />
    </div>
  );
}
