import { useTranslation } from 'react-i18next';
import { ConfirmDialog, toast } from '@/design-system/primitives';
import { exportConversation } from './model';
import { useChat } from './chat-context';

export interface ExportConversationDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Says what a transcript can hold before the file is written (L06 §5.16). */
export function ExportConversationDialog({ open, onOpenChange }: ExportConversationDialogProps) {
  const { t } = useTranslation('chat');
  const { conversation } = useChat();
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('header.exportTitle')}
      description={t('header.exportDescription')}
      confirmLabel={t('common:actions.export')}
      cancelLabel={t('common:actions.cancel')}
      tone="neutral"
      onConfirm={async () => {
        const path = await exportConversation(conversation.id);
        if (path) toast({ title: t('header.exportedTo', { path }), tone: 'success' });
      }}
    />
  );
}
