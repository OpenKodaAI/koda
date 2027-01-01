import { Bell } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Agent } from '@/domain';
import { NotificationsPopover } from './NotificationsPopover';
import { StatusItem } from './StatusItem';

export interface NotificationsItemProps {
  /** The snapshot's unread count. */
  unread: number;
  agents: Agent[];
  now: number;
  measure?: boolean;
}

/** Bell with a dot when something is unread (the Core's count, L22 §5.1). */
export function NotificationsItem({ unread, agents, now, measure }: NotificationsItemProps) {
  const { t } = useTranslation('statusbar');

  return (
    <StatusItem
      measure={measure}
      align="end"
      iconLabel={unread ? t('notifications.unread', { count: unread }) : t('notifications.label')}
      popover={<NotificationsPopover agents={agents} now={now} />}
    >
      <span className="relative flex">
        <Bell strokeWidth={1.75} />
        {unread > 0 ? (
          <span className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-danger ring-2 ring-frame" />
        ) : null}
      </span>
    </StatusItem>
  );
}
