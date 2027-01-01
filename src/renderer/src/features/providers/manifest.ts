import { CirclePlus, Cpu } from 'lucide-react';
import type { FeatureManifest } from '@/shared/feature';
import en from './i18n/en.json';
import { routes } from './routes';
import { useProviders } from './store';

export const providersFeature: FeatureManifest = {
  id: 'providers',
  routes: routes,
  locales: { en },
  commands: [
    {
      id: 'providers.go',
      titleKey: 'commands.go',
      group: 'navigation',
      icon: Cpu,
      keywords: ['models', 'providers', 'anthropic', 'openai', 'ollama', 'api key'],
      run: ({ navigate }) => navigate('/providers'),
    },
    {
      id: 'providers.add',
      titleKey: 'commands.add',
      group: 'create',
      icon: CirclePlus,
      keywords: ['provider', 'api key', 'model', 'connect'],
      run: ({ navigate }) => {
        const { setTab, select, setAdding } = useProviders.getState();
        setTab('providers');
        select(null);
        setAdding(true);
        navigate('/providers');
      },
    },
  ],
};
