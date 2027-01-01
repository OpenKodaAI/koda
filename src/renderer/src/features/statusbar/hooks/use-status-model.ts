import { useMemo } from 'react';
import { activityLine, legacyEntityId, useAgentViews, type StatusSnapshotEntity } from '@/services';
import type { Agent } from '@/domain';
import { isBusyMood, resolveAgentLive } from '@/shared/agents';
import { translateMessage } from '@/shared/i18n/translate-message';
import type { RunningAgent } from '../components/AgentsItem';
import { chipsAt } from '../lib/usage';
import { useStatusWatch, type StatusWatch } from './use-status-watch';

const none: never[] = [];

function runningAgents(
  rows: StatusSnapshotEntity['running'],
  agents: readonly Agent[],
  moods: StatusWatch['moods'],
): RunningAgent[] {
  const list: RunningAgent[] = [];
  for (const row of rows) {
    const slug = legacyEntityId(row.agentId);
    if (list.some((item) => item.agentId === slug)) continue;
    const agent = agents.find((candidate) => candidate.id === slug);
    const live = agent ? resolveAgentLive(agent, moods[agent.id]) : undefined;
    list.push({
      agentId: slug,
      ...(agent ? { agent } : {}),
      mood: live && isBusyMood(live.mood) ? live.mood : 'working',
      activity: live?.activity ?? activityLine(row.activity, translateMessage) ?? '',
      startedAt: Date.parse(row.startedAt),
      runId: row.runId,
    });
  }
  return list;
}

/**
 * Status bar data shaped for its items (L22 §9). Every number is the one of `status.watch`; the
 * agent list and `agents.live` only name the rows, and a popover reads its own list when it opens.
 * The clock moves the countdowns and the age of the machine sample, nothing else.
 */
export function useStatusModel() {
  const watch = useStatusWatch();
  const { status, moods, now } = watch;
  const agents = useAgentViews().data ?? none;
  // The bar prints minutes, so it needs a new list when a minute passes or a window resets.
  const usage = useMemo(() => chipsAt(status?.usage ?? none, now), [status?.usage, now]);
  const running = useMemo(
    () => runningAgents(status?.running ?? none, agents, moods),
    [agents, moods, status?.running],
  );
  return { ...watch, agents, usage, running };
}

export type StatusModel = ReturnType<typeof useStatusModel>;
