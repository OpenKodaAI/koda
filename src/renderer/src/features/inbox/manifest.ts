import { CheckCheck, Inbox, ListX } from 'lucide-react';
import type { FeatureManifest } from '@/shared/feature';
import en from './i18n/en.json';
import { routes } from './routes';
import { clearEarlier, markAllRead } from './lib/commands';
import { useInboxStore } from './store';

export const inboxFeature: FeatureManifest = {
  id: 'inbox',
  routes: routes,
  locales: { en },
  commands: [
    {
      id: 'inbox.go',
      titleKey: 'commands.goTo',
      group: 'navigation',
      icon: Inbox,
      keywords: ['notifications', 'decisions', 'mentions'],
      run: ({ navigate }) => navigate('/inbox'),
    },
    {
      id: 'inbox.mark-all-read',
      titleKey: 'commands.markAllRead',
      group: 'actions',
      icon: CheckCheck,
      keywords: ['inbox', 'read'],
      run: () => {
        useInboxStore.getState().setFilter('all');
        void markAllRead();
      },
    },
    {
      id: 'inbox.clear',
      titleKey: 'commands.clear',
      group: 'actions',
      icon: ListX,
      keywords: ['inbox', 'clean', 'remove'],
      run: () => {
        useInboxStore.getState().setFilter('all');
        void clearEarlier();
      },
    },
  ],
};
