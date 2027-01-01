import { SidebarWarning } from '@/features/providers';
import { BellOff, Pin } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useDates } from '@/shared/preferences';
import type { Conversation } from '@/domain';
import { AgentAvatar, AgentStack } from '@/design-system/mascots';
import { cn } from '@/shared/lib/cn';
import { useRowDrop } from '../hooks/use-drop';
import { useSidebarContext } from '../hooks/sidebar-context';
import { useSidebarNav } from '../hooks/use-sidebar-nav';
import type { SidebarSectionState } from '../lib/sidebar-model';
import { PreviewText } from './PreviewText';
import { RowMenu } from './RowMenu';
import { SidebarRow } from './SidebarRow';
import { UnreadBadge } from './UnreadBadge';
import { clockNow } from '@/shared/live';

export interface ConversationRowProps {
  conversation: Conversation;
  section: SidebarSectionState;
  /** Index of the row in the section's stored order. */
  index: number;
  isLast: boolean;
  unread: number;
  pinned: boolean;
  muted: boolean;
}

/**
 * 48px two-line row for a direct chat or a channel: avatar, name, one line of preview, and the
 * time (or the unread count) on the right. Unread rows are bold.
 */
export function ConversationRow({
  conversation,
  section,
  index,
  isLast,
  unread,
  pinned,
  muted,
}: ConversationRowProps) {
  const { t } = useTranslation('sidebar');
  const dates = useDates();
  const { agents } = useSidebarContext();
  const { go, pathname } = useSidebarNav();
  const drop = useRowDrop(section, index);
  const href = `/chat/${conversation.id}`;
  const rowKey = `conversation:${conversation.id}`;
  const members = conversation.agentIds.flatMap((id) => agents.get(id) ?? []);
  const isChannel = conversation.kind === 'channel';
  const bold = unread > 0 && !muted;
  const name = isChannel ? `#${conversation.title}` : conversation.title;

  return (
    <SidebarRow
      dragKey={rowKey}
      active={pathname === href}
      className="h-12 gap-2.5 pl-1.5"
      onActivate={(event) => go(href, event)}
      lineBefore={drop.lineBefore}
      lineAfter={isLast && drop.lineAfter}
      onDragOver={drop.onDragOver}
      onDrop={drop.onDrop}
      trailingAlign="top"
      trailing={
        <>
          {muted ? <BellOff strokeWidth={1.75} className="size-3 text-fg-faint" /> : null}
          {unread > 0 ? (
            <UnreadBadge count={unread} muted={muted} label={t('row.unread', { count: unread })} />
          ) : (
            <span className="text-2xs text-fg-muted tabular">
              {dates.relative(conversation.updatedAt, clockNow())}
            </span>
          )}
        </>
      }
      menu={
        <RowMenu
          rowKey={rowKey}
          itemRef={{ kind: 'conversation', conversationId: conversation.id }}
          name={name}
          href={href}
          sectionId={section.id}
          unread={unread}
        />
      }
    >
      <span className="flex size-9 shrink-0 items-center justify-center">
        {isChannel ? (
          <AgentStack agents={members} layout="grid" size="md" label={null} />
        ) : members[0] ? (
          <AgentAvatar agent={members[0]} size="md" ringClassName="ring-frame" label={null} />
        ) : null}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className={cn('truncate', bold ? 'font-semibold text-fg' : 'font-medium')}>
            {name}
          </span>
          <SidebarWarning row={conversation} />
          {pinned ? (
            <Pin
              strokeWidth={1.75}
              aria-label={t('row.pinned')}
              className="size-3 shrink-0 text-fg-faint"
            />
          ) : null}
        </span>
        <span className={cn('truncate text-xs', bold ? 'text-fg-secondary' : 'text-fg-muted')}>
          <PreviewText text={conversation.preview} />
        </span>
      </span>
    </SidebarRow>
  );
}
