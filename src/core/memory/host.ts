import { KodaError } from '../kernel';
import { Search, entryTokens, truncate } from './recall';
import { fromSnapshot, type Snapshot } from './snapshot';
import type { MemoryDeps } from './ports';

/**
 * What a run on a host reads of the memories that came with its automation (L11 §5.10). Writes go
 * home (L24b §5.19).
 */
export function hostMemory(d: Pick<MemoryDeps, 'estimateTokens'>) {
  return {
    search(agentId: string, input: unknown, copy: Snapshot | undefined) {
      if (copy?.agentId !== agentId) throw new KodaError('host.home_unreachable');
      const { query, limit, scope, kind } = Search.parse(input);
      if (scope === 'workspace') return { items: [] };
      const wanted = { agentId, mode: 'search' as const, query, limit, ...(kind ? { kind } : {}) };
      return { items: fromSnapshot(copy, wanted) };
    },
    recall(agentId: string, query: string, copy: Snapshot | undefined) {
      if (!copy || !query.trim()) return [];
      const wanted = { agentId, mode: 'auto' as const, query: truncate(d, query), limit: 5 };
      let left = 1000;
      return fromSnapshot(copy, wanted).filter((entry) => {
        const tokens = entryTokens(d, entry);
        if (tokens > left) return false;
        left -= tokens;
        return true;
      });
    },
  };
}
