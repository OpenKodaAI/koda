import type { RouteObject } from 'react-router';
import { lazyPage } from '@/shared/feature';

export const routes: RouteObject[] = [
  {
    path: 'welcome',
    element: lazyPage(() => import('./components/OnboardingPage'), 'OnboardingPage'),
  },
];
