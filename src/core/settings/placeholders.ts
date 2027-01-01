import { KodaError } from '../kernel';
import type { ActiveRuns, AgentDirectory, Conversations } from './ports';

/**
 * Ports from modules that have not landed in the composition root yet. They report the true M1
 * state: no agents (L10 lands with package P4), no conversations (L06, P6), no runs (M3). The
 * coordinator replaces each with the module's port when it merges.
 */

export const NO_AGENTS: AgentDirectory = {
  workspaceLead: () => Promise.resolve(null),
  firstAgent: () => Promise.resolve(null),
  outputFolders: () => Promise.resolve([]),
  liveAgents: () => Promise.resolve([]),
};

/** Never reached while there are no agents (a DM needs an agent). */
export const NO_CONVERSATIONS: Conversations = {
  openDm: () => Promise.reject(new KodaError('rpc.not_found', { detail: 'conversations.openDm' })),
};

export const NO_ACTIVE_RUNS: ActiveRuns = { count: () => 0 };
