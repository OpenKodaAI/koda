import { Languages, Monitor, Moon, Settings, Sun } from 'lucide-react';
import type { Command, FeatureManifest } from '@/shared/feature';
import { usePreferences } from '@/shared/preferences';
import { sectionIcons } from './components/section-icons';
import en from './i18n/en.json';
import { settingsSections } from './lib/settings-index';
import { routes } from './routes';

const sectionCommands: Command[] = settingsSections.map((section) => ({
  id: `settings.section.${section}`,
  titleKey: `commands.section.${section}`,
  group: 'navigation',
  icon: sectionIcons[section],
  keywords: ['settings', 'preferences', 'configurações', section],
  run: ({ navigate }) => navigate(`/settings/${section}`),
}));

export const settingsFeature: FeatureManifest = {
  id: 'settings',
  routes: routes,
  locales: { en },
  commands: [
    {
      id: 'settings.go',
      titleKey: 'commands.go',
      group: 'navigation',
      icon: Settings,
      shortcut: ['mod', ','],
      keywords: ['preferences', 'configurações'],
      run: ({ navigate }) => navigate('/settings'),
    },
    ...sectionCommands,
    {
      id: 'settings.theme.dark',
      titleKey: 'commands.themeDark',
      group: 'appearance',
      icon: Moon,
      keywords: ['theme', 'dark', 'tema', 'escuro'],
      run: () => usePreferences.getState().set({ theme: 'dark' }),
    },
    {
      id: 'settings.theme.light',
      titleKey: 'commands.themeLight',
      group: 'appearance',
      icon: Sun,
      keywords: ['theme', 'light', 'tema', 'claro'],
      run: () => usePreferences.getState().set({ theme: 'light' }),
    },
    {
      id: 'settings.theme.system',
      titleKey: 'commands.themeSystem',
      group: 'appearance',
      icon: Monitor,
      keywords: ['theme', 'system', 'auto', 'tema', 'sistema'],
      run: () => usePreferences.getState().set({ theme: 'system' }),
    },
    {
      id: 'settings.language',
      titleKey: 'commands.language',
      group: 'appearance',
      icon: Languages,
      keywords: ['language', 'idioma', 'português', 'english'],
      run: () => {
        const { locale, set } = usePreferences.getState();
        set({ locale: locale === 'en' ? 'pt-BR' : 'en' });
      },
    },
  ],
};
