import type { PriceRule, PriceRuleRef } from '@koda/contracts/entities/price';
import type { UsageCounts, UsageEventInput, UsageSource } from '@koda/contracts/entities/usage';
import type { WriteTx } from '../db';

/**
 * Ports of the usage ledger's write path (L21 §3 internal ports, §5.1–§5.3, §5.6, §5.8), §5.12). It has no
 * RPC of its own: reports and `spend` read what it writes.
 */

// ---------------------------------------------------------------------------------------------
// Offered

/** What `record` did with one usage report. */
export interface RecordResult {
  /** The row's id: the new one, or the stored row's when the key was a replay. */
  usageEventId: string;
  /** `false` when a row with the same `idempotency_key` already existed (replay, L21 §5.2). */
  recorded: boolean;
}

/** What `mirror` did with a page of a host (L21 §5.12). */
export interface MirrorOutcome {
  recorded: number;
  /** `usage.mirror_invalid`: they are logged and never stored. */
  refused: number;
  /** Their run has no copy here yet. Read the list of runs again, then give the page once more. */
  unknown: number;
}

/** The ledger port other modules call (L21 §3). */
export interface UsageLedger {
  /**
   * Validates and appends one ledger row and its `usage_hourly` projection in one transaction
   * (in `tx` when given, else its own); a replayed `idempotencyKey` changes nothing. After the
   * commit it emits `usage.recorded` and marks the `usage` topic (coalesced to 1 per second).
   * `purpose` is required by the type (L21 §5.1, AC 2).
   */
  record(event: UsageEventInput, tx?: WriteTx): RecordResult;
  /**
   * Takes rows of the ledger of a host (L21 §5.12). A page may come twice. `last` says that the
   * runs were read again, so a run without a copy is refused now. `quiet` leaves the warning about
   * refused rows to the caller, who gives the rows of one page in parts.
   */
  mirror(
    hostId: string,
    rows: readonly unknown[],
    tx: WriteTx,
    options?: { last?: boolean; quiet?: boolean },
  ): MirrorOutcome;
  /**
   * L21 §5.3 applied to `inputTokens` and `maxOutputTokens` (no cache) at the current price rule
   * (§5.4): `null` when the model has no price, 0 for a local model.
   */
  maxNextCallCost(
    modelId: string,
    inputTokens: number,
    maxOutputTokens: number,
  ): { micro: number | null };
  /** Publishes a pending coalesced `usage` topic change and cancels its timer. */
  close(): void;
}

// ---------------------------------------------------------------------------------------------
// Needed

/** A price rule as the ledger snapshots it (L04 §2.5; `(id, version)` go on the row). */
export interface PricedRule extends PriceRuleRef {
  rule: PriceRule;
}

/** The narrow slice of catalogue's `PriceRules` the ledger reads (L04 §3 `priceRuleAt`). */
export interface PriceRules {
  /** The newest rule for the model with `effective_from ≤ at`, `null` when it has no price. */
  priceRuleAt(modelId: string, at: number): PricedRule | null;
}

/** What this desktop knows of a run that a host reports about. Nothing of it comes from the host. */
export interface MirroredRun {
  sessionId: string;
  conversationId: string;
  agentId: string | null;
  parentRunId: string | null;
  rootRunId: string;
  taskId: string | null;
  automationId: string | null;
  automationRunId: string | null;
  projectId: string | null;
  /** A command-line agent did the work, not a call of Koda. */
  external: boolean;
  /** Every model of the bundle (`host_runs.model_ids`). */
  modelIds: ReadonlySet<string>;
  /** Nothing of the run can have happened before. */
  since: number;
}

/** Who pays for a model of a bundle, and the names of this desktop for it. */
export interface MirroredModel {
  source: UsageSource;
  providerId: string;
  providerBrand: string;
  providerLabel: string;
  modelSlug: string;
  modelLabel: string;
  credentialId: string | null;
}

export interface MirrorSources {
  /**
   * Only a run that this host has, or had. `automationRunId`: what the host calls the firing that
   * the run belongs to.
   */
  run(hostId: string, runId: string, automationRunId: string | null): MirroredRun | undefined;
  /** `credentialId` is the name that the host gave the account. */
  model(modelId: string, credentialId: string | null): MirroredModel | undefined;
  /** The rule by its name, when it is a price of this model. */
  rule(modelId: string, id: string, version: number): PricedRule | null;
}

/** Whether a model runs on this machine or the LAN (`maxNextCallCost` is 0 for those). */
export interface LocalModels {
  isLocal(modelId: string): boolean;
}

/**
 * L07's token count of a call that returned no usage (L21 §5.8): the provider count or the
 * calibrated estimator. `null` when nothing can be counted.
 */
export interface UsageEstimator {
  estimate(event: UsageEventInput): UsageCounts | null;
}

/** The workspace `timezone` setting (L26 §5.5): `auto` or an IANA zone, read at each insert. */
export type TimezoneSetting = () => string;
