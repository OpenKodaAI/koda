import { createHashRouter, Navigate, type RouteObject } from 'react-router';
import { fullscreenRoutes, shellRoutes } from './registry';
import { ShownRoute } from './data/ShownRoute';
import { AppShell } from './shell/AppShell';
import { PageFailed } from './shell/PageFailed';

/**
 * A page that throws is replaced inside the frame; a frame that throws, as a whole. Without them the
 * router shows its own page, in English and with the stack.
 */
export const routes: RouteObject[] = [
  {
    element: <ShownRoute />,
    errorElement: <PageFailed />,
    children: [
      {
        element: <AppShell />,
        children: [
          {
            errorElement: <PageFailed />,
            children: [
              { index: true, element: <Navigate to="/home" replace /> },
              ...shellRoutes,
              { path: '*', element: <Navigate to="/home" replace /> },
            ],
          },
        ],
      },
      ...fullscreenRoutes,
    ],
  },
];

/** Hash routing keeps deep links working under Electron's file:// origin. */
export const router = createHashRouter(routes);
