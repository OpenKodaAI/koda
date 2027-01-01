import type { z } from 'zod';
import type { BudgetBasisSchema } from '@koda/contracts/entities/guardrails';
import type { ProviderBrand, UsageWindowView } from '@koda/contracts/entities/provider';
import type { SESSION_USAGE_STATUSES } from '@koda/contracts/entities/reports';
import type { ToolClass } from '@koda/contracts/entities/tool';
import type { ReaderPool } from '../db';
import type { Clock } from '../kernel';
import type { UsageBounds } from './lifecycle';

/**
 * What the reports and alerts of L21 read from other modules (M8 breakdown §3.3). Each port answers
 * for many ids at once, so a report never asks once for each of its rows. A missing key means that
 * the owner does not know the id.
 */

/** L04 §2.8. Times are ms; `to` is null for the plan the credential has now. */
export interface PlanPeriod {
  connectionId: string;
  credentialId: string;
  name: string | null;
  monthlyMicro: number | null;
  from: number;
  to: number | null;
}

/** One window of one credential, as L04 last read it (§2.7). */
export interface CredentialWindow {
  connectionId: string;
  credentialId: string;
  windowKey: string;
  label: string;
  used: number | null;
  resetsAt: number | null;
}

export interface PlanSource {
  /** Periods that overlap `[from, to)`, also those of a credential that was removed. */
  periods(from: number, to: number): readonly PlanPeriod[];
  /** The windows of every credential that a connection has now. */
  windows(): readonly CredentialWindow[];
  /** The windows as the providers screen shows them, and up to seven past peaks for each, oldest first. */
  limits(): readonly {
    connectionId: string;
    windows: UsageWindowView[];
    history: Record<string, number[]>;
  }[];
}

export interface ConnectionName {
  brand: ProviderBrand;
  name: string;
  /** It runs on this machine or on the local network and costs nothing. */
  local: boolean;
}

/** Current names; `null` for an agent or project that is gone together with its last name. */
export interface NameSource {
  connections(ids: readonly string[]): ReadonlyMap<string, ConnectionName>;
  /** A deleted agent answers with its tombstone name and no role. */
  agents(ids: readonly string[]): ReadonlyMap<string, { name: string; role?: string }>;
  projects(ids: readonly string[]): ReadonlyMap<string, { name: string; slug?: string }>;
  /** Whether the model exists now. The ledger knows the ones that existed. */
  knownModel(id: string): boolean;
}

export interface SessionFact {
  title: string;
  agentId: string | null;
  startedAt: number;
  /** Time its runs were active until `now`. */
  activeSeconds: number;
  status: (typeof SESSION_USAGE_STATUSES)[number];
}

/** The engine answers for at most 100 sessions in one call (L21 §5.9.6). */
export interface SessionFacts {
  sessions(ids: readonly string[], now: number): ReadonlyMap<string, SessionFact>;
}

/** One finished or running step with what its tool calls were (L21 §5.9.8). */
export interface StepFact {
  id: string;
  runId: string;
  kind: 'model' | 'tool';
  startedAt: number;
  endedAt: number | null;
  /** The run ended with `failed` at this step. */
  failed: boolean;
  tools: readonly {
    name: string;
    classes: readonly ToolClass[];
    /** The first two words of a shell command, for the test runners. */
    command?: readonly [string, string?];
  }[];
}

export interface StepFacts {
  /** In order. Null: no such session. */
  steps(sessionId: string): readonly StepFact[] | null;
}

type BudgetBasis = z.infer<typeof BudgetBasisSchema>;

export interface ReportsDeps {
  readers: ReaderPool;
  clock: Clock;
  plans: Pick<PlanSource, 'periods' | 'windows'>;
  names: NameSource;
  sessions: SessionFacts;
  steps: StepFacts;
  /** The monthly budget of the workspace (L09 §5.13). */
  budget(): { limitMicro: number | null; basis: BudgetBasis };
  /** The zone of the buckets, and the first one that still has its calls. */
  bounds(): UsageBounds;
  /** Stores the text as a file that a local window can save. */
  saveExport(text: AsyncIterable<string>): Promise<{ blobId: string; changeSeq: number }>;
}
