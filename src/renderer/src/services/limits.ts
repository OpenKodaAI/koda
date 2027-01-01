import type { AGENT_LIMITS as AgentLimits } from '@koda/contracts/entities/agent';
import type { BRIDGE_LIMITS as BridgeLimits } from '@koda/contracts/entities/chat-bridge';
import type {
  AUTONOMY_ACK_VERSION as AutonomyAckVersion,
  HOST_LIMITS as HostLimits,
  ORPHAN_ACK_VERSION as OrphanAckVersion,
} from '@koda/contracts/entities/hosts';
import type { PROVIDER_LIMITS as ProviderLimits } from '@koda/contracts/entities/provider';
import type {
  MESSAGE_MATCH_MAX as MessageMatchMax,
  SEARCH_HOME_MAX as SearchHomeMax,
} from '@koda/contracts/entities/search';
import type {
  CHANNEL_LIMITS as ChannelLimits,
  WORKER_LIMITS as WorkerLimits,
} from '@koda/contracts/entities/workers';
import type { WORKERS_PAGE_MAX as WorkersPageMax } from '@koda/contracts/rpc/channels';

/**
 * Limits of the contract that a screen or the mock Core needs. The modules that hold them bring
 * Zod, which stays out of the bundle. Each type is the literal of the contract, so another value
 * there does not compile here.
 */

type RunLimit = 'taskLimit' | 'maxSteps' | 'maxRunMinutes';
export const AGENT_RUN_LIMITS: Pick<typeof AgentLimits, RunLimit> = {
  taskLimit: { min: 1, max: 8 },
  maxSteps: { min: 5, max: 500 },
  maxRunMinutes: { min: 1, max: 240 },
};

type ConnectionLimit = 'maxInFlight' | 'maxConcurrentRuns';
export const CONNECTION_LIMITS: {
  [K in ConnectionLimit]: Pick<(typeof ProviderLimits)[K], 'min' | 'max'>;
} = {
  maxInFlight: { min: 1, max: 32 },
  maxConcurrentRuns: { min: 1, max: 16 },
};

export const CHANNEL_LIMITS: typeof ChannelLimits = { titleMax: 80, members: 12 };

export const WORKER_LIMITS: typeof WorkerLimits = {
  nameMax: 60,
  summaryMax: 600,
  continueTextMax: 4_000,
  instructionMax: 8_000,
  replyMax: 8_000,
};

export const WORKERS_PAGE_MAX: typeof WorkersPageMax = 100;

export const BRIDGE_LIMITS: typeof BridgeLimits = {
  pairings: 20,
  labelMax: 80,
  hourly: { min: 1, max: 300, default: 30 },
  queue: { min: 1, max: 20, default: 5 },
};

export const MESSAGE_MATCH_MAX: typeof MessageMatchMax = 100;
export const SEARCH_HOME_MAX: typeof SearchHomeMax = 4;

/** The statement about a host that takes the `portable` Core (L24b §5.29). Its module has no Zod. */
export { PORTABLE_ACK_VERSION } from '@koda/contracts/host-meta';

/** The statements about a host that runs on its own. A new text there needs a new text here. */
export const AUTONOMY_ACK_VERSION: typeof AutonomyAckVersion = 1;
export const ORPHAN_ACK_VERSION: typeof OrphanAckVersion = 1;
export const HOST_DAYS: Pick<typeof HostLimits, 'maxOfflineDays' | 'orphanDays'> = {
  maxOfflineDays: 365,
  orphanDays: 3_650,
};
