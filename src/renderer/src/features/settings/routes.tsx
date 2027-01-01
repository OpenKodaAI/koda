import type { RouteObject } from 'react-router';
import { lazyPage } from '@/shared/feature';

// One element for the paths of one page, so it keeps its state between them.
const settingsPage = lazyPage(() => import('./components/SettingsPage'), 'SettingsPage');

export const routes: RouteObject[] = [
  { path: 'settings', element: settingsPage },
  { path: 'settings/:section', element: settingsPage },
];
