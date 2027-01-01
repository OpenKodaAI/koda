import { useTranslation } from 'react-i18next';
import { ConfirmDialog, toast } from '@/design-system/primitives';
import { clearConversation } from '../../store/chat-commands';
import { useChat } from '../chat-context';

export interface ClearConversationDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Confirms clearing the open conversation's messages (and so the agent's context). */
export function ClearConversationDialog({ open, onOpenChange }: ClearConversationDialogProps) {
  const { t } = useTranslation('chat');
  const { conversation } = useChat();
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('context.clearTitle')}
      description={t('context.clearDescription')}
      confirmLabel={t('common:actions.clear')}
      cancelLabel={t('common:actions.cancel')}
      onConfirm={() => {
        void clearConversation(conversation.id).then((cleared) => {
          if (cleared) toast({ title: t('context.cleared') });
        });
      }}
    />
  );
}
