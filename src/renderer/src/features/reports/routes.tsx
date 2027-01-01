import type { RouteObject } from 'react-router';
import { lazyPage } from '@/shared/feature';

export const routes: RouteObject[] = [
  { path: 'reports', element: lazyPage(() => import('./components/ReportsPage'), 'ReportsPage') },
];
