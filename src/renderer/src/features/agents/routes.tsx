import type { RouteObject } from 'react-router';
import { lazyPage } from '@/shared/feature';

export const routes: RouteObject[] = [
  { path: 'agents', element: lazyPage(() => import('./list/AgentsPage'), 'AgentsPage') },
  {
    path: 'agents/new',
    element: lazyPage(() => import('./create/CreateAgentPage'), 'CreateAgentPage'),
  },
  {
    path: 'agents/skills',
    element: lazyPage(() => import('./skills/SkillsLibraryPage'), 'SkillsLibraryPage'),
  },
  {
    path: 'agents/:agentId',
    element: lazyPage(() => import('./editor/AgentEditorPage'), 'AgentEditorPage'),
  },
];
