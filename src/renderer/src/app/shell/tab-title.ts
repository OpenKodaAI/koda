import type { LucideIcon } from 'lucide-react';
import { conceptIcons as c } from '@/design-system/icons';

const areas: Record<string, { navKey: string; icon: LucideIcon }> = {
  home: { navKey: 'home', icon: c.home },
  inbox: { navKey: 'inbox', icon: c.inbox },
  tasks: { navKey: 'tasks', icon: c.task },
  automations: { navKey: 'automations', icon: c.automation },
  agents: { navKey: 'agents', icon: c.agent },
  integrations: { navKey: 'integrations', icon: c.integration },
  providers: { navKey: 'providers', icon: c.provider },
  code: { navKey: 'code', icon: c.code },
  reports: { navKey: 'reports', icon: c.report },
  settings: { navKey: 'settings', icon: c.settings },
  chat: { navKey: '', icon: c.chat },
};

/**
 * Fallback title (a `common:nav.*` key) and icon for a tab whose page has not described itself yet.
 */
export function tabFallback(path: string): { navKey?: string; icon: LucideIcon } {
  const area = areas[path.split('/')[1] ?? ''];
  return area ? { navKey: area.navKey || undefined, icon: area.icon } : { icon: c.chat };
}
