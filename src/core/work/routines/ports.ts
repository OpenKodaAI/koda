import type { TriggerInput } from '@koda/contracts/entities/automation-trigger';
import type { PermissionMode } from '@koda/contracts/entities/common';
import type { Routine } from '@koda/contracts/entities/automations';
import type { Db, WriteTx } from '../../db';

/** What this module needs (L18 §5.15). Compose wires it. */

/** The run behind a tool call. */
export interface CallingRun {
  runId: string;
  rootRunId: string;
  agentId: string;
  chainDepth: number;
  mode: PermissionMode;
  tainted: boolean;
}

export interface RoutineProvenance {
  modeCap: PermissionMode | null;
  chainDepth: number;
}

export interface RoutineRuns {
  facts(runId: string): CallingRun | undefined;
  /** Routine writes that this run and its workers made or are making, before the given call. */
  writes(rootRunId: string, stepId: string): number;
}

interface RoutineAuthor {
  runId: string;
  agentId: string;
  /** What the routine remembers after this write; `current` is null for text no agent wrote. */
  provenance(current: RoutineProvenance | null): RoutineProvenance;
}

interface RoutineText {
  name: string;
  prompt: string;
  trigger: TriggerInput;
}

/** The rows, which belong to the automations module. Each write joins the caller's transaction. */
export interface RoutineStore {
  list(agentId: string): Routine[];
  create(tx: WriteTx, draft: RoutineText, by: RoutineAuthor): StoredRoutine;
  update(
    tx: WriteTx,
    id: string,
    patch: { [K in keyof RoutineText]?: RoutineText[K] | undefined },
    by: RoutineAuthor,
  ): StoredRoutine;
  remove(tx: WriteTx, id: string, agentId: string): void;
  runNow(tx: WriteTx, id: string, by: Omit<CallingRun, 'rootRunId'>): string;
}

export interface StoredRoutine {
  id: string;
  enabled: number;
  paused_reason: string | null;
}

export interface RoutinesDeps {
  db: Db;
  routines: RoutineStore;
  runs: RoutineRuns;
  /** L17 §5.13: the same rule as for tasks. It never widens a cap or lowers a depth. */
  provenance(current: RoutineProvenance | null, run: CallingRun): RoutineProvenance;
  /** `guardrails.tasks.maxChainDepth` (L09 §5.6.3). */
  maxChainDepth(): number;
}
