import type { ToolCall } from '@/domain';

export interface WorkSummary {
  /** Each kind of step once, in the order of its first use. */
  kinds: { kind: ToolCall['kind']; count: number }[];
  added: number;
  removed: number;
  failed: number;
}

/** What a folded piece of work did, for its one line. */
export function summarizeWork(calls: readonly ToolCall[]): WorkSummary {
  const counts = new Map<ToolCall['kind'], number>();
  for (const { kind } of calls) counts.set(kind, (counts.get(kind) ?? 0) + 1);
  return {
    kinds: [...counts].map(([kind, count]) => ({ kind, count })),
    added: calls.reduce((sum, call) => sum + (call.added ?? 0), 0),
    removed: calls.reduce((sum, call) => sum + (call.removed ?? 0), 0),
    failed: calls.filter((call) => call.status === 'failed').length,
  };
}
