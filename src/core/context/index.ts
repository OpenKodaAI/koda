/** Assembly, token accounting and session compaction (L07). */
import type { Db } from '../db';
import type { Clock } from '../kernel';
import { createAssembler, type AssemblerDeps } from './assembly/assembler';
import { sentResults, type SentResults } from './assembly/sent-results';
import type { ContextFacade, ConversationsRead } from './ports';
import { createSlashCommands } from './slash-commands';
import { createTokenAccounting, type TokenAccountingModule } from './tokens/accounting';
import { calibrationStore } from './tokens/calibration';
import { estimateCaches } from './tokens/estimates';
import { stepEstimates, usageEstimator } from './tokens/step-estimates';

export { isSkillCommand } from './slash-commands';
export {
  summaryInputTokens,
  system as summaryInstructions,
  validSummary,
} from './compaction/summary';
export { createCompactions } from './compaction/service';
export type { CompactionDeps } from './compaction/deps';
export type * from './ports';
export { buildPreamble, spokenFor } from './assembly/turn-context';
export { runtimeRoot, catchUp, type RuntimeMessage } from './compaction/runtime';
export type { ContextResources } from './assembly/resources';
export type { TokenAccountingModule } from './tokens/accounting';
export { KODA_PROMPT_VERSION } from './prompts/version';
export { RESULT_PREVIEW_ONLY, OUTCOME_UNKNOWN_RESULT, RESOLVED_RESULT } from './prompts/templates';
export type { SentResults } from './assembly/sent-results';
export { truncateToTokens, o200kCount } from './tokens/tokenizer';
export { familyOfBrand } from './tokens/calibration';
export { resolveAutoCompact } from './tokens/snapshot-row';
export {
  bufferTokensFor,
  compactionThreshold,
  limitTokensOf,
  outputReserveOf,
} from './tokens/thresholds';

/** The assembler's ports that other modules provide (S, T, G, catalogue, agents, storage). */
export type AssemblerPorts = Omit<
  AssemblerDeps,
  'db' | 'clock' | 'caches' | 'calibration' | 'steps'
>;

export interface ContextModule {
  accounting: TokenAccountingModule;
  /** For `usage`'s ledger (L21 §5.8), offered through compose. */
  estimator: ReturnType<typeof usageEstimator>;
  facade: ContextFacade;
  /** What each tool call's result sent to the model (history replays it, §5.1). */
  sentResults: SentResults;
  /** Builds the assembler once S, T and G are composed (breakdown §2.5 steps 7–9). */
  assembler(ports: AssemblerPorts): ReturnType<typeof createAssembler>;
}

export function createContext(deps: {
  db: Db;
  clock: Clock;
  conversations: ConversationsRead;
  supportsCompact?(runtime: string, sessionId?: string): boolean;
}): ContextModule {
  const { db, clock } = deps;
  const calibration = calibrationStore({ db, clock });
  const caches = estimateCaches({ db, clock });
  const steps = stepEstimates();
  return {
    accounting: createTokenAccounting({ db, clock, calibration, steps }),
    estimator: usageEstimator({ steps, calibration }),
    facade: createSlashCommands(deps),
    sentResults: sentResults({ db, clock }),
    assembler: (ports) => createAssembler({ ...ports, db, clock, caches, calibration, steps }),
  };
}
