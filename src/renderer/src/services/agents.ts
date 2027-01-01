import { useMemo } from 'react';
import { KodaError } from '@koda/contracts/errors';
import type { Agent as CoreAgent, AgentSummary } from '@koda/contracts/entities/agent';
import { usePagedQuery, useQuery, type QueryResult } from './data/hooks';
import type { QueryStatus } from './data/entry';
import { readQuery } from './data/read';
import { coreEntityId } from './legacy/fixture-ids';
import { LEGACY_UNAVAILABLE } from './legacy/unavailable';
import type { Resource } from './use-resource';
import { agentExtras } from './views/agent-extras';
import { toAgentView, type AgentView, type Translate } from './views/agents';

/**
 * Agents for every screen (L30 §5.3, §5.9 row 8): `agents.list` / `agents.get` through the query
 * cache, mapped to the `Agent` view. Replaces the legacy `services.agents.list/get`.
 */

const LIST_INPUT = {} as const;

/** `agents.get` input for a screen id (a fixture slug on the web target). */
export function agentQueryInput(id: string): { id: CoreAgent['id'] } {
  return { id: coreEntityId('agt', id) as CoreAgent['id'] };
}

function unavailable(): KodaError {
  return new KodaError('rpc.not_found', { detail: LEGACY_UNAVAILABLE });
}

function asResource<T>(status: QueryStatus, data: T | undefined, error: unknown): Resource<T> {
  if (status === 'ready' && data !== undefined) return { status: 'ready', data, error: undefined };
  if (status === 'loading') return { status: 'loading', data: undefined, error: undefined };
  const failure = error instanceof Error ? error : unavailable();
  return { status: 'error', data: undefined, error: failure };
}

/** A missing agent is not an error for the screens: they show their not-found state. */
function isMissing(error: KodaError | undefined): boolean {
  return error?.code === 'agent.not_found' || error?.code === 'rpc.invalid_input';
}

/** Every non-archived agent, in sidebar order. */
export function useAgentViews(translate?: Translate): Resource<AgentView[]> {
  const list = usePagedQuery('agents.list', LIST_INPUT);
  return useMemo(() => {
    const views = list.items.map((row: AgentSummary) =>
      toAgentView(row, agentExtras(row.id), translate),
    );
    return asResource(list.status, list.status === 'ready' ? views : undefined, list.error);
  }, [list.items, list.status, list.error, translate]);
}

/** One agent by screen id; `data` is undefined when it does not exist (or was deleted). */
export function useAgentView(
  id: string,
  translate?: Translate,
): Resource<AgentView | undefined> & { refetch: () => Promise<void> } {
  const query: QueryResult<CoreAgent> = useQuery('agents.get', agentQueryInput(id));
  const { status, data, error, refetch } = query;
  return useMemo(() => {
    if (status === 'error' && isMissing(error)) {
      return { status: 'ready' as const, data: undefined, error: undefined, refetch };
    }
    const view = data ? toAgentView(data, agentExtras(data.id), translate) : undefined;
    // `op: delete` leaves a ready entry with no data (L30 §5.6): the not-found state.
    if (status === 'ready') return { status, data: view, error: undefined, refetch };
    return { ...asResource<AgentView | undefined>(status, view, error), refetch };
  }, [status, data, error, translate, refetch]);
}

/** `useAgentViews` for loaders outside React (`Promise.all` of the unmigrated screens). */
export async function loadAgentViews(translate?: Translate): Promise<AgentView[]> {
  const page = await readQuery('agents.list', LIST_INPUT);
  return page.items.map((row) => toAgentView(row, agentExtras(row.id), translate));
}

/** One agent by screen id, or undefined when there is none. */
export async function loadAgentView(id: string): Promise<AgentView | undefined> {
  try {
    const row = await readQuery('agents.get', agentQueryInput(id));
    return toAgentView(row, agentExtras(row.id));
  } catch (error) {
    if (error instanceof KodaError && isMissing(error)) return undefined;
    throw error;
  }
}
