import { useMemo } from 'react';
import {
  legacyEntityId,
  usePagedQueries,
  useAgentViews,
  useConversationViews,
  useLeadAgent,
  usePagedQuery,
  useProviderViews,
  useQuery,
  useTaskList,
} from '@/services';
import { projectInput, useProjects, type Project } from '@/services/code';
import type { SearchData } from '../lib/build-index';

/** What the window already knows, for the empty query and to dress the hits of the Core. */
const TASKS_INPUT = { sort: 'updated', limit: 50 } as const;

/** The review cache of the trusted projects. Opening search must never poll a forge (R3260). */
const cachedPulls = (projects: Project[]) =>
  projects
    .filter((repo) => repo.trust === 'trusted' && repo.host !== 'local')
    .map((repo) => ({ ...projectInput(repo.id), state: 'all', cacheOnly: true }) as const);

const NONE: never[] = [];

/**
 * Each list fills in on its own: one that is late, fails or is not served leaves its rows out,
 * and the commands work meanwhile. Typed queries are ranked by the Core (`useCoreSearch`).
 */
export function useSearchData(): SearchData {
  const agents = useAgentViews().data ?? NONE;
  const conversations = useConversationViews().data ?? NONE;
  const providers = useProviderViews().data ?? NONE;
  const repos = useProjects().data ?? NONE;
  const tasks = useTaskList(TASKS_INPUT).items;
  const automations = usePagedQuery('automations.list', {}).items;
  const needsYou = useQuery('search.home', {}).data?.needsYou ?? NONE;
  const lead = useLeadAgent();
  const inputs = useMemo(() => cachedPulls(repos), [repos]);
  const pulls = usePagedQueries('code.listPulls', inputs);
  return useMemo(
    () => ({
      agents,
      conversations,
      providers,
      repos,
      tasks,
      automations,
      needsYou,
      lead,
      pullRequests: pulls.flatMap((list) =>
        list.items.map((pull) => ({ ...pull, repoId: legacyEntityId(pull.repoId) })),
      ),
    }),
    [agents, conversations, providers, repos, tasks, automations, needsYou, lead, pulls],
  );
}
