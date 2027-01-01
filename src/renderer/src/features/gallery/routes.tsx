import type { RouteObject } from 'react-router';
import { lazyPage } from '@/shared/feature';

export const routes: RouteObject[] = [
  { path: '_ds', element: lazyPage(() => import('./components/GalleryPage'), 'GalleryPage') },
];
