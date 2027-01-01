import type { RouteObject } from 'react-router';
import { lazyPage } from '@/shared/feature';

export const routes: RouteObject[] = [
  {
    path: 'chat/:conversationId',
    element: lazyPage(() => import('./components/ChatPage'), 'ChatPage'),
  },
];
