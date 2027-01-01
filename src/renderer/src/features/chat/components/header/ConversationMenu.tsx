import {
  CircleCheck,
  Download,
  Ellipsis,
  Eraser,
  Link2,
  RotateCcw,
  Trash2,
  type LucideIcon,
} from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import {
  ConfirmDialog,
  IconButton,
  Menu,
  MenuItem,
  MenuSeparator,
  toast,
} from '@/design-system/primitives';
import { coreEntityId, ON_THIS_COMPUTER, useQuery } from '@/services';
import { useChat } from '../chat-context';
import { ClearConversationDialog } from '../context/ClearConversationDialog';
import { deleteConversation, finishConversation, reopenConversation, useChatStore } from '../model';
import { ExportConversationDialog } from '../ExportConversationDialog';
import { ActivityItem } from './ActivityItem';
import { PinItem } from './PinItem';
import { usePinned } from './use-pinned';

type Ask = 'export' | 'clear' | 'finish' | 'delete';
const icon = (Icon: LucideIcon) => <Icon strokeWidth={1.75} />;

/** The ⋯ menu of a conversation: its pin, link and file, and how it ends (L06 §4.3). */
export function ConversationMenu() {
  const { t } = useTranslation('chat');
  const navigate = useNavigate();
  const { conversation } = useChat();
  const { id } = conversation;
  const busy = useChatStore((state) => state.chats[id]?.busy ?? false);
  const row = useQuery('conversations.get', { id: coreEntityId('cnv', id) as `cnv_${string}` }).data
    ?.conversation;
  const [ask, setAsk] = useState<Ask>();
  const pin = usePinned();
  const name = conversation.kind === 'channel' ? `#${conversation.title}` : conversation.title;
  // A chat with an agent goes on, so only a session or a fork has an end. A worker ends by itself,
  // and an import is a record.
  const open = row?.status === 'active';
  const finishes = open && (row.origin === 'fork' || (row.kind === 'session' && user(row.origin)));
  const reopens = row !== undefined && !open && row.origin !== 'worker' && row.origin !== 'import';

  const finish = async () => {
    if (!(await finishConversation(id, busy))) return;
    toast({
      title: t('header.finished', { name }),
      action: { label: t('common:actions.undo'), onClick: () => void reopenConversation(id) },
    });
  };
  const remove = async () => {
    if (!(await deleteConversation(id))) return;
    toast({ title: t('header.deleted', { name }) });
    void navigate('/home', { replace: true });
  };
  const dialog = (which: Ask) => ({
    open: ask === which,
    onOpenChange: (shown: boolean) => setAsk(shown ? which : undefined),
    cancelLabel: t('common:actions.cancel'),
  });

  return (
    <>
      <Menu
        align="end"
        trigger={<IconButton label={t('common:actions.more')}>{icon(Ellipsis)}</IconButton>}
      >
        <PinItem pin={pin} />
        <MenuItem
          icon={icon(Link2)}
          onSelect={() => {
            void navigator.clipboard?.writeText(`koda://chat/${coreEntityId('cnv', id)}`);
            toast({ title: t('toolbar.linkCopied'), duration: 1800 });
          }}
        >
          {t('header.copyLink')}
        </MenuItem>
        {ON_THIS_COMPUTER ? (
          <MenuItem icon={icon(Download)} onSelect={() => setAsk('export')}>
            {t('header.export')}
          </MenuItem>
        ) : null}
        <ActivityItem />
        <MenuSeparator />
        {finishes ? (
          <MenuItem
            icon={icon(CircleCheck)}
            onSelect={() => (busy ? setAsk('finish') : void finish())}
          >
            {t('header.finish')}
          </MenuItem>
        ) : null}
        {reopens ? (
          <MenuItem icon={icon(RotateCcw)} onSelect={() => void reopenConversation(id)}>
            {t('header.reopen')}
          </MenuItem>
        ) : null}
        <MenuItem icon={icon(Eraser)} onSelect={() => setAsk('clear')}>
          {t('header.clear')}
        </MenuItem>
        {ON_THIS_COMPUTER ? (
          <MenuItem icon={icon(Trash2)} tone="danger" onSelect={() => setAsk('delete')}>
            {t('header.delete')}
          </MenuItem>
        ) : null}
      </Menu>
      <ExportConversationDialog
        open={ask === 'export'}
        onOpenChange={(shown) => setAsk(shown ? 'export' : undefined)}
      />
      <ClearConversationDialog
        open={ask === 'clear'}
        onOpenChange={(shown) => setAsk(shown ? 'clear' : undefined)}
      />
      <ConfirmDialog
        {...dialog('finish')}
        title={t('header.finishTitle', { name })}
        description={t('header.finishDescription')}
        confirmLabel={t('header.finish')}
        onConfirm={() => void finish()}
      />
      <ConfirmDialog
        {...dialog('delete')}
        title={t('header.deleteTitle', { name })}
        description={t('header.deleteDescription')}
        confirmLabel={t('header.delete')}
        tone="danger"
        onConfirm={() => void remove()}
      />
    </>
  );
}

const user = (origin: string) => origin !== 'worker' && origin !== 'import';
