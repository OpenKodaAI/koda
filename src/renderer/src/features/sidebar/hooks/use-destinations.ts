import type { LucideIcon } from 'lucide-react';
import { conceptIcons as c } from '@/design-system/icons';
import { useSidebarContext } from './sidebar-context';

export interface Destination {
  id: 'home' | 'inbox' | 'tasks' | 'automations' | 'agents' | 'reports';
  path: string;
  icon: LucideIcon;
  count?: number;
  /** Amber counts are things waiting on the user. */
  tone?: 'default' | 'warning';
}

/** The fixed destinations (Home first) with their live counts. */
export function useDestinations(): Destination[] {
  const { unread, needsYou } = useSidebarContext();

  return [
    { id: 'home', path: '/home', icon: c.home },
    { id: 'inbox', path: '/inbox', icon: c.inbox, count: unread },
    { id: 'tasks', path: '/tasks', icon: c.task, count: needsYou, tone: 'warning' },
    { id: 'automations', path: '/automations', icon: c.automation },
    { id: 'agents', path: '/agents', icon: c.agent },
    { id: 'reports', path: '/reports', icon: c.report },
  ];
}
