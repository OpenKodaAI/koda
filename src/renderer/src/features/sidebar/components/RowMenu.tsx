import {
  Archive,
  ArrowRightLeft,
  Bell,
  BellOff,
  ExternalLink,
  Mail,
  MailOpen,
  Pin,
  PinOff,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { MenuItem, MenuSeparator, MenuSub, toast } from '@/design-system/primitives';
import { canDrop } from '../lib/sidebar-model';
import { useSidebarStore } from '../lib/sidebar-store';
import type { SidebarItemRef } from '@/domain';
import { useSidebarNav } from '../hooks/use-sidebar-nav';
import { sectionName } from '../hooks/use-section-name';

export interface RowMenuProps {
  rowKey: string;
  itemRef: SidebarItemRef;
  /** Display name, for the archive toast. */
  name: string;
  href: string;
  sectionId: string;
  /** Conversation rows get read/mute/pin; others only move, open and archive. */
  unread?: number;
  /** Row-specific items shown first, before moving and opening. */
  leading?: ReactNode;
}

const icon = { strokeWidth: 1.75 } as const;

/** Actions shared by the row ⋯ menu and its context menu. */
export function RowMenu({ rowKey, itemRef, name, href, sectionId, unread, leading }: RowMenuProps) {
  const { t } = useTranslation('sidebar');
  const { openInNewTab } = useSidebarNav();
  const sections = useSidebarStore((state) => state.sections) ?? [];
  const pinned = useSidebarStore((state) => Boolean(state.pinned[rowKey]));
  const muted = useSidebarStore((state) => Boolean(state.muted[rowKey]));
  const store = useSidebarStore.getState;
  const isConversation = itemRef.kind === 'conversation';
  const targets = sections.filter((s) => s.id !== sectionId && canDrop(s, itemRef));

  const archive = () => {
    store().archive(rowKey);
    toast({
      title: t('row.archived', { name }),
      action: { label: t('common:actions.undo'), onClick: () => store().unarchive(rowKey) },
    });
  };

  return (
    <>
      {isConversation ? (
        <>
          <MenuItem
            icon={pinned ? <PinOff {...icon} /> : <Pin {...icon} />}
            onSelect={() => store().togglePinned(rowKey)}
          >
            {pinned ? t('row.unpin') : t('row.pin')}
          </MenuItem>
          <MenuItem
            icon={unread ? <MailOpen {...icon} /> : <Mail {...icon} />}
            onSelect={() => store().setRead(itemRef.conversationId, Boolean(unread))}
          >
            {unread ? t('row.markRead') : t('row.markUnread')}
          </MenuItem>
          <MenuItem
            icon={muted ? <Bell {...icon} /> : <BellOff {...icon} />}
            onSelect={() => store().toggleMuted(rowKey)}
          >
            {muted ? t('row.unmute') : t('row.mute')}
          </MenuItem>
          <MenuSeparator />
        </>
      ) : null}
      {leading ? (
        <>
          {leading}
          <MenuSeparator />
        </>
      ) : null}
      <MenuSub
        label={t('row.moveTo')}
        icon={<ArrowRightLeft {...icon} />}
        disabled={!targets.length}
      >
        {targets.map((target) => (
          <MenuItem key={target.id} onSelect={() => store().moveItem(rowKey, target.id, 0)}>
            {sectionName(target, (kind) => t(`section.builtIn.${kind}`))}
          </MenuItem>
        ))}
      </MenuSub>
      <MenuItem icon={<ExternalLink {...icon} />} onSelect={() => openInNewTab(href)}>
        {t('row.openNewTab')}
      </MenuItem>
      <MenuSeparator />
      <MenuItem icon={<Archive {...icon} />} onSelect={archive}>
        {t('row.archive')}
      </MenuItem>
    </>
  );
}
