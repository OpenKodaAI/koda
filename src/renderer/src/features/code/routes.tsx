import type { RouteObject } from 'react-router';
import { lazyPage } from '@/shared/feature';

export const routes: RouteObject[] = [
  { path: 'code', element: lazyPage(() => import('./projects/ProjectsPage'), 'ProjectsPage') },
  {
    path: 'code/:repoId',
    element: lazyPage(() => import('./shared/CodeIndexRedirect'), 'CodeIndexRedirect'),
  },
  {
    path: 'code/:repoId/changes/:worktreeId',
    element: lazyPage(() => import('./changes/ChangesPage'), 'ChangesPage'),
  },
  { path: 'code/:repoId/pulls', element: lazyPage(() => import('./pulls/PullsPage'), 'PullsPage') },
  {
    path: 'code/:repoId/pulls/:number',
    element: lazyPage(() => import('./pulls/PullDetailPage'), 'PullDetailPage'),
  },
  {
    path: 'code/:repoId/issues',
    element: lazyPage(() => import('./issues/IssuesPage'), 'IssuesPage'),
  },
  {
    path: 'code/:repoId/pipelines',
    element: lazyPage(() => import('./pipelines/PipelinesPage'), 'PipelinesPage'),
  },
  {
    path: 'code/:repoId/pipelines/:pipelineId',
    element: lazyPage(() => import('./pipelines/PipelineDetailPage'), 'PipelineDetailPage'),
  },
  {
    path: 'code/:repoId/terminal',
    element: lazyPage(() => import('./terminal/TerminalPage'), 'TerminalPage'),
  },
];
