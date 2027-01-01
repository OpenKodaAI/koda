import type { RouteObject } from 'react-router';
import { lazyPage } from '@/shared/feature';

// One element for the paths of one page, so it keeps its state between them.
const tasksPage = lazyPage(() => import('./components/TasksPage'), 'TasksPage');

/**
 * The drawer route renders the same page so the board stays behind the drawer. `tasks/workflow`
 * is a static segment, so it ranks above `tasks/:taskId`.
 */
export const routes: RouteObject[] = [
  { path: 'tasks', element: tasksPage },
  {
    path: 'tasks/workflow',
    element: lazyPage(() => import('./workflow/components/WorkflowPage'), 'WorkflowPage'),
  },
  { path: 'tasks/:taskId', element: tasksPage },
];
