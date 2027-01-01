import { Blocks, ServerCog } from 'lucide-react';
import type { FeatureManifest } from '@/shared/feature';
import en from './i18n/en.json';
import { routes } from './routes';
import { useIntegrations } from './store';

export const integrationsFeature: FeatureManifest = {
  id: 'integrations',
  routes: routes,
  locales: { en },
  commands: [
    {
      id: 'integrations.go',
      titleKey: 'commands.go',
      group: 'navigation',
      icon: Blocks,
      keywords: ['integrations', 'tools', 'connect', 'github', 'slack'],
      run: ({ navigate }) => navigate('/integrations'),
    },
    {
      id: 'integrations.addMcp',
      titleKey: 'commands.addMcp',
      group: 'create',
      icon: ServerCog,
      keywords: ['mcp', 'server', 'tools'],
      run: ({ navigate }) => {
        navigate('/integrations');
        useIntegrations.getState().setMcpDialogOpen(true);
      },
    },
  ],
};
