import { Bot, Plus } from 'lucide-react';
import { conceptIcons } from '@/design-system/icons';
import type { FeatureManifest } from '@/shared/feature';
import en from './i18n/en.json';
import { routes } from './routes';
import { useSkillsStore } from './store/skills-store';

export const agentsFeature: FeatureManifest = {
  id: 'agents',
  routes,
  locales: { en },
  commands: [
    {
      id: 'agents.go',
      titleKey: 'commands.go',
      group: 'navigation',
      icon: Bot,
      keywords: ['agents', 'team', 'mascots'],
      run: ({ navigate }) => navigate('/agents'),
    },
    {
      id: 'agents.new',
      titleKey: 'commands.new',
      group: 'create',
      icon: Plus,
      keywords: ['agent', 'create', 'add', 'template'],
      run: ({ navigate }) => navigate('/agents/new'),
    },
    {
      id: 'agents.templates',
      titleKey: 'commands.templates',
      group: 'navigation',
      icon: Bot,
      keywords: ['templates', 'saved', 'reuse', 'my templates'],
      run: ({ navigate }) => navigate('/agents?tab=templates'),
    },
    {
      id: 'agents.skills',
      titleKey: 'commands.skills',
      group: 'navigation',
      icon: conceptIcons.skill,
      keywords: ['skills', 'library', 'abilities', 'playbook'],
      run: ({ navigate }) => navigate('/agents/skills'),
    },
    {
      id: 'agents.newSkill',
      titleKey: 'commands.newSkill',
      group: 'create',
      icon: conceptIcons.skill,
      keywords: ['skill', 'create', 'library'],
      run: ({ navigate }) => {
        navigate('/agents/skills');
        useSkillsStore.getState().openNew({ scope: 'global' });
      },
    },
  ],
};
