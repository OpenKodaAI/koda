import type { ComponentType } from 'react';
import type { NavigateFunction } from 'react-router';
import type { AvatarAgent } from '@/design-system/mascots';
import type { AgentStatus } from '@/design-system/primitives';
import type { ProviderBrand } from '@/domain';
import { fuzzyMatch, wordPrefixMatch, type MatchRange } from '@/services';
import { GROUPS, scopeGroup, type GroupId, type Scope } from './scope';

export type Leading =
  | { kind: 'agent'; agent: AvatarAgent }
  | { kind: 'channel'; agents: AvatarAgent[] }
  | { kind: 'status'; status: AgentStatus }
  | { kind: 'icon'; icon: ComponentType<{ className?: string; strokeWidth?: number }> }
  | { kind: 'provider'; brand: ProviderBrand };

export type Meta =
  | { kind: 'time'; at: string }
  | { kind: 'shortcut'; keys: string[] }
  | { kind: 'text'; text: string };

/** One thing quick search can find. Either navigates (`href`) or runs (`run`). */
export interface SearchItem {
  id: string;
  group: GroupId;
  title: string;
  subtitle?: string;
  subtitleRanges?: MatchRange[];
  /** Extra words that match but are not shown. */
  keywords?: string[];
  meta?: Meta;
  leading: Leading;
  href?: string;
  run?: (context: { navigate: NavigateFunction }) => void;
  /** Conversations that are channels (the `#` scope). */
  channel?: boolean;
}

export interface RankedItem {
  item: SearchItem;
  /** Highlight ranges inside `item.title`. */
  ranges: MatchRange[];
  score: number;
}

export interface ResultGroup {
  id: GroupId;
  items: RankedItem[];
  /** Matches before the per-group limit. */
  total: number;
}

/**
 * Scores one item. The title is matched fuzzily and highlighted; subtitle and keywords only match on
 * word prefixes, score lower and are not highlighted.
 */
export function rankItem(item: SearchItem, query: string): RankedItem | null {
  const title = fuzzyMatch(query, item.title);
  // Below one point per typed character the match is mostly gaps: too loose to show.
  if (title && title.score >= query.replace(/\s+/g, '').length)
    return { item, ranges: title.ranges, score: title.score };
  let best: number | null = null;
  for (const extra of [item.subtitle, ...(item.keywords ?? [])]) {
    if (!extra) continue;
    const score = wordPrefixMatch(query, extra);
    if (score !== null && (best === null || score > best)) best = score;
  }
  return best === null ? null : { item, ranges: [], score: best * 0.5 };
}

export interface SearchOptions {
  scope?: Scope | null;
  /** Rows per group before "Show all". Ignored inside a scope. */
  limit?: number;
}

/**
 * Filters and ranks items into groups in the fixed palette order. Within a group the best score
 * comes first; ties keep the source order. Inside a scope only that group is returned, unlimited.
 */
export function searchItems(
  items: SearchItem[],
  query: string,
  { scope = null, limit = 5 }: SearchOptions = {},
): ResultGroup[] {
  const trimmed = query.trim();
  const group = scope ? scopeGroup(scope) : null;
  if (!trimmed && !scope) return [];

  const pool = items.filter(
    (item) => (!group || item.group === group) && (scope !== 'channels' || item.channel),
  );
  const ranked = trimmed
    ? pool
        .map((item) => rankItem(item, trimmed))
        .filter((entry): entry is RankedItem => entry !== null)
        .sort((a, b) => b.score - a.score)
    : pool.map((item) => ({ item, ranges: [], score: 0 }));

  const groups: ResultGroup[] = [];
  for (const id of GROUPS) {
    if (group && id !== group) continue;
    const matches = ranked.filter((entry) => entry.item.group === id);
    if (!matches.length) continue;
    groups.push({
      id,
      items: scope ? matches : matches.slice(0, limit),
      total: matches.length,
    });
  }
  return groups;
}
