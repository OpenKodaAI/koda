import type { LucideIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { conceptIcons as c } from '@/design-system/icons';
import { useQuery, useTaskCounts } from '@/services';

export interface Destination {
  id: 'home' | 'inbox' | 'tasks' | 'automations' | 'agents' | 'reports';
  path: string;
  icon: LucideIcon;
  /** Unread inbox items, and tasks that wait for the user. Unknown until the Core answers. */
  count?: number;
  /** Amber counts are things waiting on the user. */
  tone?: 'default' | 'warning';
}

/**
 * The fixed destinations (Home first) with their live counts. The two numbers are the Core's
 * (L25 §5.7): never a count of what a list happens to hold.
 */
export function useDestinations(): Destination[] {
  const unread = useQuery('inbox.counts', {}).data?.all;
  const needsYou = useTaskCounts().data?.needsYou;

  return [
    { id: 'home', path: '/home', icon: c.home },
    { id: 'inbox', path: '/inbox', icon: c.inbox, count: unread },
    { id: 'tasks', path: '/tasks', icon: c.task, count: needsYou, tone: 'warning' },
    { id: 'automations', path: '/automations', icon: c.automation },
    { id: 'agents', path: '/agents', icon: c.agent },
    { id: 'reports', path: '/reports', icon: c.report },
  ];
}

/** `Inbox · 7 unread`: a place with what waits in it, for the dot that only shows that it does. */
export function useDestinationName() {
  const { t } = useTranslation('sidebar');
  return ({ id, count, tone }: Destination) =>
    count
      ? `${t(`destinations.${id}`)} · ${t(tone ? 'destinations.needsYou' : 'destinations.unread', { count })}`
      : t(`destinations.${id}`);
}
