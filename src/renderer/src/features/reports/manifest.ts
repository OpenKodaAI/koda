import { ChartColumn, Wallet } from 'lucide-react';
import type { FeatureManifest } from '@/shared/feature';
import en from './i18n/en.json';
import { useReportsStore } from './lib/reports-store';
import { routes } from './routes';

export const reportsFeature: FeatureManifest = {
  id: 'reports',
  routes: routes,
  locales: { en },
  commands: [
    {
      id: 'reports.go',
      titleKey: 'commands.go',
      group: 'navigation',
      icon: ChartColumn,
      keywords: ['usage', 'cost', 'tokens', 'billing', 'uso', 'custo'],
      run: ({ navigate }) => navigate('/reports'),
    },
    {
      id: 'reports.budget',
      titleKey: 'commands.budget',
      group: 'actions',
      icon: Wallet,
      keywords: ['budget', 'limit', 'orçamento'],
      run: ({ navigate }) => {
        navigate('/reports');
        useReportsStore.getState().setBudgetDialogOpen(true);
      },
    },
  ],
};
