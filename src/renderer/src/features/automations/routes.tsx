import type { RouteObject } from 'react-router';
import { lazyPage } from '@/shared/feature';

export const routes: RouteObject[] = [
  {
    path: 'automations',
    element: lazyPage(() => import('./components/AutomationsPage'), 'AutomationsPage'),
  },
  {
    path: 'automations/:automationId',
    element: lazyPage(() => import('./components/AutomationDetailPage'), 'AutomationDetailPage'),
  },
];
