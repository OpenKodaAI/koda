import { Gauge, PanelBottom } from 'lucide-react';
import type { FeatureManifest } from '@/shared/feature';
import { usePreferences } from '@/shared/preferences';
import en from './i18n/en.json';

export const statusbarFeature: FeatureManifest = {
  id: 'statusbar',
  locales: { en },
  commands: [
    {
      id: 'statusbar.detail',
      titleKey: 'commands.toggleDetail',
      group: 'appearance',
      icon: PanelBottom,
      keywords: ['status bar', 'compact', 'detailed'],
      run: () => {
        const { statusBarDetail, set } = usePreferences.getState();
        set({ statusBarDetail: statusBarDetail === 'compact' ? 'detailed' : 'compact' });
      },
    },
    {
      id: 'statusbar.usage-display',
      titleKey: 'commands.toggleUsage',
      group: 'appearance',
      icon: Gauge,
      keywords: ['usage', 'quota', 'remaining', 'limits'],
      run: () => {
        const { usageDisplay, set } = usePreferences.getState();
        set({ usageDisplay: usageDisplay === 'used' ? 'remaining' : 'used' });
      },
    },
  ],
};
