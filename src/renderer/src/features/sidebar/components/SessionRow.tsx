import { SidebarWarning } from '@/features/providers';
import { useTranslation } from 'react-i18next';
import { useDates } from '@/shared/preferences';
import type { Conversation } from '@/domain';
import { StatusGlyph } from '@/design-system/primitives';
import { useSidebarContext } from '../hooks/sidebar-context';
import { useNow } from '@/shared/live';
import { useSidebarNav } from '../hooks/use-sidebar-nav';
import { SidebarRow } from './SidebarRow';

export interface SessionRowProps {
  session: Conversation;
}

/** A coding session inside a worktree: 28px, indented, with model slug and time. */
export function SessionRow({ session }: SessionRowProps) {
  const { t } = useTranslation('sidebar');
  const dates = useDates();
  const { statuses } = useSidebarContext();
  const { go, pathname } = useSidebarNav();
  const href = `/chat/${session.id}`;
  const now = useNow();
  const status = statuses?.get(session.id) ?? 'idle';

  return (
    <SidebarRow
      active={pathname === href}
      className="h-7 gap-2 pl-11 text-xs"
      onActivate={(event) => go(href, event)}
      trailing={
        <span className="text-2xs text-fg-muted tabular">
          {dates.relative(session.updatedAt, now)}
        </span>
      }
    >
      <StatusGlyph status={status} size={12} label={statuses && t(`status.${status}`)} />
      <span className="min-w-0 flex-1 truncate">{session.title}</span>
      <SidebarWarning row={session} />
      {session.modelId ? (
        <span className="hidden max-w-20 shrink truncate font-mono text-2xs text-fg-muted @[17rem]:inline">
          {session.modelId}
        </span>
      ) : null}
    </SidebarRow>
  );
}
