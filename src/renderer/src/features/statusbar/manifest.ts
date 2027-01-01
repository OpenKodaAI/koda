import { Gauge } from 'lucide-react';
import type { FeatureManifest } from '@/shared/feature';
import { usePreferences } from '@/shared/preferences';
import en from './i18n/en.json';

export const statusbarFeature: FeatureManifest = {
  id: 'statusbar',
  locales: { en },
  commands: [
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
