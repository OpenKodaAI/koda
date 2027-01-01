import type { RouteObject } from 'react-router';
import { lazyPage } from '@/shared/feature';

export const routes: RouteObject[] = [
  { path: 'home', element: lazyPage(() => import('./components/HomePage'), 'HomePage') },
];
