import type * as z from 'zod';
import type { Routine } from '@koda/contracts/entities/automations';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import { WORK_TOOL_LIMITS, type WorkToolInputs, type WorkTools } from '../../tools';
import type { CallingRun, RoutinesDeps, StoredRoutine } from './ports';

/** The five routine tools (L18 §5.15, L08 §5.10). A refusal is `guardrail.denied`. */

export type RoutineWriteName =
  'routine_create' | 'routine_update' | 'routine_delete' | 'routine_run_now';

/** A write in the transaction of its caller. `made`: the writes of its tree before this one. */
export type RoutineWrites = {
  [N in RoutineWriteName]: (
    tx: WriteTx,
    input: z.output<WorkToolInputs[N]>,
    run: CallingRun,
    made: number,
  ) => { output: object };
};

export interface RoutineTools {
  tools: Pick<WorkTools, 'routine_list' | RoutineWriteName>;
  /** For a run that is not here (L24b §5.19). */
  asAgent: RoutineWrites;
  list(agentId: string): { routines: object[] };
}

const denied = (reason: string): KodaError =>
  new KodaError('guardrail.denied', { params: { reason } });

const listed = (routine: Routine) => ({
  routine_id: routine.id,
  name: routine.name,
  enabled: routine.enabled,
  paused_reason: routine.pausedReason ?? null,
  trigger: routine.trigger,
  next_run_at: routine.nextRunAt ?? null,
  author: routine.author,
});

/** `paused_reason` tells the model that a person has to confirm it first. */
const written = (routine: StoredRoutine) => ({
  output: {
    routine_id: routine.id,
    enabled: routine.enabled === 1,
    paused_reason: routine.paused_reason,
  },
});

export function routineTools(deps: RoutinesDeps): RoutineTools {
  const { db, routines, runs } = deps;

  function runOf(runId: string): CallingRun {
    const run = runs.facts(runId);
    if (!run) throw new KodaError('tool.unavailable');
    return run;
  }

  /** The routine runs one step further down the chain than the run that asks (L09 §5.6.3). */
  function assertDepth(run: CallingRun): void {
    if (run.chainDepth + 1 > deps.maxChainDepth()) throw denied('chain_depth');
  }

  const author = (run: CallingRun) => ({
    runId: run.runId,
    agentId: run.agentId,
    provenance: (current: Parameters<RoutinesDeps['provenance']>[0]) => {
      assertDepth(run);
      return deps.provenance(current, run);
    },
  });

  function assertRoom(made: number): void {
    if (made >= WORK_TOOL_LIMITS.routineWritesPerRun) throw denied('routine_limit');
  }

  const asAgent: RoutineWrites = {
    routine_create(tx, { name, instruction, trigger }, run, made) {
      assertRoom(made);
      return written(routines.create(tx, { name, prompt: instruction, trigger }, author(run)));
    },
    routine_update(tx, { routine_id: id, name, instruction, trigger }, run, made) {
      assertRoom(made);
      const patch = { name, prompt: instruction, trigger };
      return written(routines.update(tx, id, patch, author(run)));
    },
    routine_delete(tx, { routine_id: id }, run, made) {
      assertRoom(made);
      routines.remove(tx, id, run.agentId);
      return { output: { ok: true } };
    },
    routine_run_now(tx, { routine_id: id }, run) {
      assertDepth(run);
      const automationRunId = routines.runNow(tx, id, run);
      return { output: { routine_id: id, automation_run_id: automationRunId } };
    },
  };
  /** Counts and writes in one transaction, so two calls of one step cannot share the last write. */
  const local = <N extends RoutineWriteName>(name: N) => ({
    execute: async (
      input: Parameters<RoutineWrites[N]>[1],
      call: { runId: string; stepId: string },
    ) => {
      const run = runOf(call.runId);
      return db.write((tx) =>
        asAgent[name](tx, input as never, run, runs.writes(run.rootRunId, call.stepId)),
      );
    },
  });

  return {
    asAgent,
    tools: {
      routine_list: {
        execute: (_input, call) => Promise.resolve({ output: listOf(runOf(call.runId).agentId) }),
      },
      routine_create: local('routine_create'),
      routine_update: local('routine_update'),
      routine_delete: local('routine_delete'),
      routine_run_now: local('routine_run_now'),
    },
    list: listOf,
  };

  function listOf(agentId: string) {
    return { routines: routines.list(agentId).map(listed) };
  }
}
