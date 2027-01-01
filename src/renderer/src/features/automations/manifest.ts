import { CalendarPlus, Webhook, Workflow } from 'lucide-react';
import type { FeatureManifest } from '@/shared/feature';
import en from './i18n/en.json';
import { routes } from './routes';
import { useAutomationsView } from './store/view-store';

export const automationsFeature: FeatureManifest = {
  id: 'automations',
  routes: routes,
  locales: { en },
  commands: [
    {
      id: 'automations.go',
      titleKey: 'commands.go',
      group: 'navigation',
      icon: Workflow,
      keywords: ['routines', 'schedule', 'cron', 'automações'],
      run: ({ navigate }) => navigate('/automations'),
    },
    {
      id: 'automations.new',
      titleKey: 'commands.new',
      group: 'create',
      icon: CalendarPlus,
      keywords: ['automation', 'schedule', 'routine', 'automação'],
      run: ({ navigate }) => {
        navigate('/automations');
        useAutomationsView.getState().setNewOpen(true);
      },
    },
    {
      id: 'automations.newWebhook',
      titleKey: 'commands.newWebhook',
      group: 'create',
      icon: Webhook,
      keywords: ['webhook', 'automation', 'automação'],
      run: ({ navigate }) => {
        navigate('/automations');
        useAutomationsView.getState().startWith('webhook');
      },
    },
  ],
};
