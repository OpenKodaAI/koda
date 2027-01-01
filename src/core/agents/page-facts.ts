import type { ViewDeps } from './view';

/**
 * What a page of agents shows beside its rows (L10 §3.1, R5686): one statement per kind of fact, not
 * one per agent. A port without the reading of many is asked once per agent.
 */
export function pageFacts(ids: readonly { id: string; paused: boolean }[], deps: ViewDeps) {
  const all = ids.map(({ id }) => id);
  const live = deps.live.forAgents?.(ids);
  const grants = deps.grants.listOf?.(all);
  const skills = deps.skills.factsOf?.(all);
  const usage = deps.accounting?.summaries?.(all);
  const counts = deps.store.contentCountsOf(all);
  return {
    live: (agent: { id: string; paused: boolean }) =>
      live?.get(agent.id) ?? deps.live.forAgent(agent),
    grants: (id: string) => (grants ? (grants.get(id) ?? []) : deps.grants.list(id)),
    disabledSkills: (id: string) =>
      skills ? (skills.get(id)?.disabled ?? []) : deps.skills.disabledSkills(id),
    skills: (id: string) => (skills ? (skills.get(id)?.count ?? 0) : deps.skills.count(id)),
    usage: (id: string) =>
      usage?.get(id) ?? deps.accounting?.summary(id) ?? { usedBytes: null, status: null },
    counts: (id: string) => counts.get(id),
  };
}

export type PageFacts = ReturnType<typeof pageFacts>;
