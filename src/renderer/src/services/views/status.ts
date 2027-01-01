import type {
  AgentLiveItem,
  StatusSnapshotEntity,
  StatusWatchItem,
} from '@koda/contracts/entities/status';
import { legacyEntityId } from '../legacy/fixture-ids';
import type { Translate } from './agents';
import { activityLine } from './tools';

/**
 * Status and live-facts view mappers (L22 §3, L10 §3.3, L30 §5.3): `status.watch` items folded
 * into one snapshot, and `agents.live` items as the live store's entries. Unknown stays unknown (AGENTS.md rule 12).
 */

/** Applies a `status.watch` item: `full` replaces, `patch` overwrites whole top-level fields. */
export function applyStatusItem(
  current: StatusSnapshotEntity | undefined,
  item: StatusWatchItem,
): StatusSnapshotEntity | undefined {
  if ('full' in item) return item.full;
  return current ? { ...current, ...item.patch } : current;
}

/** One agent's live state as the screens show it (the shape of the live store's entries). */
export interface AgentLiveView {
  /** The id the screens route by (`legacyEntityId`: the fixture slug on the web). */
  agentId: string;
  mood: AgentLiveItem['mood'];
  /** The translated activity line; null when idle. */
  activity: string | null;
  workingCount: number;
  /** Share (0–1) of the context window in use; null when the Core has no snapshot. */
  contextUsage: number | null;
}

/** The used share of the window of a context snapshot; null when it is empty of a limit. */
export function contextShare(usage: AgentLiveItem['contextUsage']): number | null {
  if (!usage || usage.limitTokens <= 0) return null;
  const used = usage.categories.reduce((sum, category) => sum + category.tokens, 0);
  return Math.min(1, used / usage.limitTokens);
}

export function toAgentLiveView(item: AgentLiveItem, translate: Translate): AgentLiveView {
  return {
    agentId: legacyEntityId(item.agentId),
    mood: item.mood,
    activity: activityLine(item.activity, translate),
    workingCount: item.workingCount,
    contextUsage: contextShare(item.contextUsage),
  };
}
