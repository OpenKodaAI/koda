import { Hand } from 'lucide-react';
import type { FeatureManifest } from '@/shared/feature';
import en from './i18n/en.json';
import { routes } from './routes';

export const onboardingFeature: FeatureManifest = {
  id: 'onboarding',
  fullscreenRoutes: routes,
  locales: { en },
  commands: [
    {
      id: 'onboarding.welcome',
      titleKey: 'commands.welcome',
      group: 'navigation',
      icon: Hand,
      keywords: ['onboarding', 'tour', 'setup', 'intro', 'welcome'],
      run: ({ navigate }) => navigate('/welcome'),
    },
  ],
};
