import { useMemo } from 'react';
import { integrationHref } from '@/features/integrations';
import { coreEntityId, useQuery, useTaskList } from '@/services';
import { useIntegrationViews, useMcpServers } from '@/services/integrations';
import { chatReferences, type ChatReference } from './references';

/** The tasks that changed last: nobody looks for an older one by typing `@`. */
const RECENT_TASKS = { sort: 'updated', showClosed: true, limit: 100 } as const;

/**
 * What `@` can name in the chat with an agent. A source that does not answer offers nothing. The
 * list stays the same object while it says the same: a new one draws the whole transcript again.
 */
export function useReferences(agentId: string | undefined): ChatReference[] {
  const coreId = agentId && coreEntityId('agt', agentId);
  const integrations = useIntegrationViews().data;
  const servers = useMcpServers().data;
  const tasks = useTaskList(RECENT_TASKS).items;
  const knowledge = useQuery(
    'knowledge.list',
    { agentId: coreId as `agt_${string}` },
    { enabled: !!coreId },
  ).data;
  const found = useMemo(
    () =>
      JSON.stringify(
        chatReferences({ integrations, servers, tasks, knowledge }, agentId, integrationHref),
      ),
    [integrations, servers, tasks, knowledge, agentId],
  );
  return useMemo(() => JSON.parse(found) as ChatReference[], [found]);
}
