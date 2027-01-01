import { Bell } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useDates } from '@/shared/preferences';
import { useNavigate } from 'react-router';
import type { Agent } from '@/domain';
import { AgentAvatar } from '@/design-system/mascots';
import { Button, PopoverClose } from '@/design-system/primitives';
import { legacyEntityId, legacyRoute, useQuery } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';
import { cn } from '@/shared/lib/cn';
import { toBellRows } from '../lib/bell';
import { ListState } from './ListState';
import { PopoverSection } from './PopoverSection';

export interface NotificationsPopoverProps {
  agents: Agent[];
  now: number;
}

/** The latest five items of the inbox (`inbox.latest`, L25). */
export function NotificationsPopover({ agents, now }: NotificationsPopoverProps) {
  const { t } = useTranslation('statusbar');
  const dates = useDates();
  const navigate = useNavigate();
  const query = useQuery('inbox.latest', { count: 5 });
  const latest = toBellRows(query.data ?? [], {
    translate: translateMessage,
    agentId: legacyEntityId,
    route: legacyRoute,
  });

  return (
    <PopoverSection
      title={t('notifications.title')}
      className="flex flex-col gap-0.5 px-1.5 pb-1.5"
      footer={
        <PopoverClose asChild>
          <Button size="sm" variant="ghost" onClick={() => navigate('/inbox')}>
            {t('notifications.all')}
          </Button>
        </PopoverClose>
      }
    >
      <ListState query={query} empty={latest.length === 0 ? t('notifications.empty') : undefined} />
      {latest.map((item) => {
        const agent = item.agentId ? agents.find((a) => a.id === item.agentId) : undefined;
        return (
          <PopoverClose asChild key={item.id}>
            <button
              type="button"
              onClick={() => navigate(item.href)}
              className="flex items-start gap-2.5 rounded-md px-1.5 py-1.5 text-left outline-none hover:bg-hover focus-visible:bg-hover"
            >
              {agent ? (
                <AgentAvatar agent={agent} size="sm" showStatus={false} label={null} />
              ) : (
                <Bell strokeWidth={1.75} className="mt-0.5 size-4 shrink-0 text-fg-muted" />
              )}
              <span className="flex min-w-0 flex-1 flex-col">
                <span
                  className={cn(
                    'truncate text-sm',
                    item.read ? 'text-fg-secondary' : 'font-medium text-fg',
                  )}
                >
                  {item.title}
                </span>
                <span className="truncate text-xs text-fg-muted">{item.body}</span>
              </span>
              <span className="shrink-0 text-2xs text-fg-muted tabular">
                {dates.relative(item.at, now)}
              </span>
            </button>
          </PopoverClose>
        );
      })}
    </PopoverSection>
  );
}
