import type { RouteObject } from 'react-router';
import { lazyPage } from '@/shared/feature';

export const routes: RouteObject[] = [
  {
    path: 'integrations',
    element: lazyPage(() => import('./components/IntegrationsPage'), 'IntegrationsPage'),
  },
];
