import type { RouteObject } from 'react-router';
import { lazyPage } from '@/shared/feature';

export const routes: RouteObject[] = [
  { path: 'inbox', element: lazyPage(() => import('./components/InboxPage'), 'InboxPage') },
];
