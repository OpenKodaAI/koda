import { MessageSquare, SquarePen } from 'lucide-react';
import { openQuickSearch } from '@/features/search';
import type { FeatureManifest } from '@/shared/feature';
import en from './i18n/en.json';
import { routes } from './routes';

export const chatFeature: FeatureManifest = {
  id: 'chat',
  routes: routes,
  locales: { en },
  commands: [
    {
      id: 'chat.go',
      titleKey: 'commands.goToChat',
      group: 'navigation',
      icon: MessageSquare,
      keywords: ['chat', 'messages', 'dm'],
      run: () => openQuickSearch('navigate', 'conversations'),
    },
    {
      id: 'chat.new',
      titleKey: 'commands.newChat',
      group: 'create',
      icon: SquarePen,
      keywords: ['chat', 'message', 'conversation', 'talk'],
      shortcut: ['mod', 'N'],
      run: () => openQuickSearch('new-chat'),
    },
  ],
};
