import {
  Bell,
  Bot,
  Compass,
  Cpu,
  GitBranch,
  Inbox,
  Info,
  Keyboard,
  Languages,
  ListPlus,
  MessageSquarePlus,
  Monitor,
  Moon,
  Palette,
  PanelLeft,
  PanelRight,
  Plug,
  Settings2,
  Shield,
  Sun,
  SunMoon,
  Workflow,
} from 'lucide-react';
import type { ComponentType } from 'react';
import { useLayout } from '@/shared/layout';
import { resolveTheme, usePreferences } from '@/shared/preferences';
import { openQuickSearch, type RegisteredCommand } from '../store';

/** Settings sections (route slug → icon). Titles live under `settings.<slug>` in this namespace. */
export const SETTINGS_SECTIONS: { slug: string; icon: ComponentType<{ className?: string }> }[] = [
  { slug: 'general', icon: Settings2 },
  { slug: 'appearance', icon: Palette },
  { slug: 'language', icon: Languages },
  { slug: 'notifications', icon: Bell },
  { slug: 'shortcuts', icon: Keyboard },
  { slug: 'providers', icon: Cpu },
  { slug: 'integrations', icon: Plug },
  { slug: 'git', icon: GitBranch },
  { slug: 'privacy', icon: Shield },
  { slug: 'about', icon: Info },
];

const ns = 'search';

/**
 * Commands quick search always offers, whatever features register: appearance, language, panels and
 * the common "new …" actions. A registered command with the same title replaces its built-in twin.
 */
export const builtInCommands: RegisteredCommand[] = [
  {
    id: 'search.new-chat',
    namespace: ns,
    titleKey: 'commands.newChat',
    group: 'create',
    icon: MessageSquarePlus,
    keywords: ['conversation', 'message', 'talk'],
    shortcut: ['mod', 'N'],
    run: () => openQuickSearch('new-chat'),
  },
  {
    id: 'search.new-agent',
    namespace: ns,
    titleKey: 'commands.newAgent',
    group: 'create',
    icon: Bot,
    keywords: ['teammate', 'create'],
    run: ({ navigate }) => navigate('/agents/new'),
  },
  {
    id: 'search.new-task',
    namespace: ns,
    titleKey: 'commands.newTask',
    group: 'create',
    icon: ListPlus,
    keywords: ['todo', 'issue'],
    run: ({ navigate }) => navigate('/tasks', { state: { create: true } }),
  },
  {
    id: 'search.new-automation',
    namespace: ns,
    titleKey: 'commands.newAutomation',
    group: 'create',
    icon: Workflow,
    keywords: ['schedule', 'routine', 'cron'],
    run: ({ navigate }) => navigate('/automations', { state: { create: true } }),
  },
  {
    id: 'search.theme-dark',
    namespace: ns,
    titleKey: 'commands.themeDark',
    group: 'appearance',
    icon: Moon,
    keywords: ['theme', 'appearance', 'night'],
    run: () => usePreferences.getState().set({ theme: 'dark' }),
  },
  {
    id: 'search.theme-light',
    namespace: ns,
    titleKey: 'commands.themeLight',
    group: 'appearance',
    icon: Sun,
    keywords: ['theme', 'appearance', 'day'],
    run: () => usePreferences.getState().set({ theme: 'light' }),
  },
  {
    id: 'search.theme-system',
    namespace: ns,
    titleKey: 'commands.themeSystem',
    group: 'appearance',
    icon: Monitor,
    keywords: ['theme', 'appearance', 'auto'],
    run: () => usePreferences.getState().set({ theme: 'system' }),
  },
  {
    id: 'search.toggle-theme',
    namespace: ns,
    titleKey: 'commands.toggleTheme',
    group: 'appearance',
    icon: SunMoon,
    keywords: ['theme', 'dark', 'light', 'appearance'],
    run: () => {
      const { theme, set } = usePreferences.getState();
      set({ theme: resolveTheme(theme) === 'dark' ? 'light' : 'dark' });
    },
  },
  {
    id: 'search.lang-en',
    namespace: ns,
    titleKey: 'commands.languageEn',
    group: 'appearance',
    icon: Languages,
    keywords: ['language', 'english', 'idioma'],
    run: () => usePreferences.getState().set({ locale: 'en' }),
  },
  {
    id: 'search.lang-pt',
    namespace: ns,
    titleKey: 'commands.languagePt',
    group: 'appearance',
    icon: Languages,
    keywords: ['language', 'portugues', 'idioma', 'brasil'],
    run: () => usePreferences.getState().set({ locale: 'pt-BR' }),
  },
  {
    id: 'search.toggle-sidebar',
    namespace: ns,
    titleKey: 'commands.toggleSidebar',
    group: 'actions',
    icon: PanelLeft,
    keywords: ['hide', 'show', 'panel'],
    shortcut: ['mod', 'B'],
    run: () => useLayout.getState().toggleSidebar(),
  },
  {
    id: 'search.toggle-right-panel',
    namespace: ns,
    titleKey: 'commands.toggleRightPanel',
    group: 'actions',
    icon: PanelRight,
    keywords: ['hide', 'show', 'inspector', 'details'],
    shortcut: ['mod', '.'],
    run: () => useLayout.getState().toggleRightPanel(),
  },
  {
    id: 'search.go-inbox',
    namespace: ns,
    titleKey: 'commands.goInbox',
    group: 'navigation',
    icon: Inbox,
    keywords: ['notifications', 'decisions'],
    run: ({ navigate }) => navigate('/inbox'),
  },
  {
    id: 'search.welcome',
    namespace: ns,
    titleKey: 'commands.welcome',
    group: 'navigation',
    icon: Compass,
    keywords: ['onboarding', 'tour', 'setup', 'intro'],
    run: ({ navigate }) => navigate('/welcome'),
  },
];

/** The suggested actions shown with an empty query. */
export const SUGGESTED_COMMAND_IDS = [
  'search.new-chat',
  'search.new-agent',
  'search.new-task',
  'search.toggle-theme',
];
