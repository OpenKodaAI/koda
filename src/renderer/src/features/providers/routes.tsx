import type { RouteObject } from 'react-router';
import { lazyPage } from '@/shared/feature';

export const routes: RouteObject[] = [
  {
    path: 'providers',
    element: lazyPage(() => import('./components/ProvidersPage'), 'ProvidersPage'),
  },
];
