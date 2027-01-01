import { useMemo } from 'react';
import { useQuery } from '@/services';
import { coreResultGroups, scopeUsesCore, type CoreHitContext } from '../lib/core-results';
import type { ResultGroup } from '../lib/results';
import type { Scope } from '../lib/scope';

/** Characters `search.query` accepts (L25 §3.1). */
const MAX_QUERY = 200;

/** Query the indexed groups without silently ranking a stale local copy on failure. */
export function useCoreSearch(query: string, scope: Scope | null, context: CoreHitContext) {
  const q = query.trim().slice(0, MAX_QUERY);
  const enabled = q.length > 0 && scopeUsesCore(scope);
  const input = scope ? { q, scope: scope as Exclude<Scope, 'commands' | 'settings'> } : { q };
  const result = useQuery('search.query', input, { enabled });
  const data = enabled && result.status === 'ready' ? result.data : undefined;

  const groups = useMemo<ResultGroup[] | undefined>(() => {
    if (!enabled || result.status === 'unavailable') return undefined;
    if (!data) return [];
    return coreResultGroups(data.groups, context);
  }, [enabled, result.status, data, context]);
  return {
    groups,
    loading: enabled && result.status === 'loading',
    failed: enabled && result.status === 'error',
    retry: result.refetch,
  };
}
