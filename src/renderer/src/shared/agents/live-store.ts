import { create } from 'zustand';
import type { AgentMood, ID } from '@/domain';

/** What an agent is doing right now, when it differs from its stored record. */
export interface AgentLive {
  mood: AgentMood;
  /** One line on the current activity. `undefined` keeps the stored line; `null` clears it. */
  activity?: string | null;
  /** Runs working now (`agents.live`). `undefined`: the live feed did not say. */
  workingCount?: number;
  /**
   * Share (0–1) of the context window in use, from the Core's snapshot (`agents.live`). `null`: the
   * Core has no snapshot, so the figure is unknown. `undefined`: the live feed did not say.
   */
  contextUsage?: number | null;
}

interface AgentLiveState {
  live: Record<ID, AgentLive>;
  /** Sets the live state of one agent. */
  setLive: (agentId: ID, next: AgentLive) => void;
  /** Drops the live state so the agent shows its stored mood again. */
  clearLive: (agentId: ID) => void;
  reset: () => void;
}

/** Live mood and activity per agent. Every avatar reads it, so one write animates the agent everywhere. */
export const useAgentLiveStore = create<AgentLiveState>((set) => ({
  live: {},
  setLive: (agentId, next) => set((state) => ({ live: { ...state.live, [agentId]: next } })),
  clearLive: (agentId) =>
    set((state) => {
      if (!(agentId in state.live)) return state;
      const { [agentId]: _removed, ...rest } = state.live;
      return { live: rest };
    }),
  reset: () => set({ live: {} }),
}));

interface LiveSource {
  id: ID;
  mood: AgentMood;
  activity?: string;
}

/** Resolves an agent's current mood and activity: the live state when there is one, else the record. */
export function resolveAgentLive(agent: LiveSource, live: AgentLive | undefined) {
  if (!live) return { mood: agent.mood, activity: agent.activity };
  const activity = live.activity === undefined ? agent.activity : (live.activity ?? undefined);
  return { mood: live.mood, activity };
}

/** Current mood and activity of an agent, following the live store. */
export function useAgentLive(agent: LiveSource) {
  const live = useAgentLiveStore((state) => state.live[agent.id]);
  return resolveAgentLive(agent, live);
}

/**
 * The context-window share an agent screen shows: the live feed's when it has spoken (`null` is
 * its answer "no snapshot", shown as unknown), else the stored view's, else unknown. Never a
 * default 0 (AGENTS.md rule 12).
 */
export function resolveContextUsage(
  stored: number | null | undefined,
  live: AgentLive | undefined,
): number | null {
  if (live && live.contextUsage !== undefined) return live.contextUsage;
  return stored ?? null;
}

/** The working count an agent screen shows: the live feed's when it has spoken, else the stored. */
export function resolveWorkingCount(stored: number | undefined, live: AgentLive | undefined) {
  return live?.workingCount ?? stored ?? 0;
}

/** Context share of an agent (0–1), or null while unknown. */
export function useAgentContextUsage(agent: {
  id: ID;
  contextUsage?: number | null;
}): number | null {
  const live = useAgentLiveStore((state) => state.live[agent.id]);
  return resolveContextUsage(agent.contextUsage, live);
}

/** How many runs of an agent are working now. */
export function useAgentWorkingCount(agent: { id: ID; workingCount?: number }): number {
  const live = useAgentLiveStore((state) => state.live[agent.id]);
  return resolveWorkingCount(agent.workingCount, live);
}

/** Current mood only (cheaper selector for avatars). */
export function useAgentMood(agent: Pick<LiveSource, 'id' | 'mood'>): AgentMood {
  return useAgentLiveStore((state) => state.live[agent.id]?.mood ?? agent.mood);
}

/**
 * Current mood by id, for callers whose agent may have no id (drafts, illustrations): without
 * an id the fallback is returned unchanged.
 */
export function useLiveMood(agentId: ID | undefined, fallback: AgentMood): AgentMood {
  return useAgentLiveStore(
    (state) => (agentId ? state.live[agentId]?.mood : undefined) ?? fallback,
  );
}

/** Moods that mean the agent is doing something right now. */
export const busyMoods: ReadonlySet<AgentMood> = new Set(['thinking', 'working', 'speaking']);

/** Whether a mood means the agent is doing something right now. */
export function isBusyMood(mood: AgentMood): boolean {
  return busyMoods.has(mood);
}
