import { ListFilter, PanelLeft } from 'lucide-react';
import type { FeatureManifest } from '@/shared/feature';
import { useLayout } from '@/shared/layout';
import en from './i18n/en.json';
import { useSidebarStore } from './lib/sidebar-store';

export const sidebarFeature: FeatureManifest = {
  id: 'sidebar',
  locales: { en },
  commands: [
    {
      id: 'sidebar.toggle',
      titleKey: 'commands.toggle',
      group: 'appearance',
      icon: PanelLeft,
      shortcut: ['mod', 'B'],
      keywords: ['sidebar', 'rail', 'collapse'],
      run: () => useLayout.getState().toggleSidebar(),
    },
    {
      id: 'sidebar.unread-only',
      titleKey: 'commands.unreadOnly',
      group: 'actions',
      icon: ListFilter,
      keywords: ['unread', 'filter'],
      run: () => {
        const { unreadOnly, setUnreadOnly } = useSidebarStore.getState();
        setUnreadOnly(!unreadOnly);
      },
    },
  ],
};
