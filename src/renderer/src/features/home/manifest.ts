import { conceptIcons } from '@/design-system/icons';
import type { FeatureManifest } from '@/shared/feature';
import en from './i18n/en.json';
import { routes } from './routes';

export const homeFeature: FeatureManifest = {
  id: 'home',
  routes: routes,
  locales: { en },
  commands: [
    {
      id: 'home.go',
      titleKey: 'commands.go',
      group: 'navigation',
      icon: conceptIcons.home,
      keywords: ['home', 'start', 'summary', 'overview', 'dashboard', 'início', 'resumo'],
      run: ({ navigate }) => navigate('/home'),
    },
  ],
};
