import type { AgentDirectory, Jobs } from './ports';

/**
 * Defaults for the ports the engine consumes, until their packages are composed: no agents (every
 * create fails `agent.not_found`, never an invented agent) and a jobs queue that runs nothing (a
 * tombstone then waits for P3's queue, or `purgeExpired`, to be purged).
 */
export const emptyAgentDirectory: AgentDirectory = { get: () => undefined };

export const noJobs: Jobs = {
  register: () => undefined,
  enqueue: () => undefined,
};
