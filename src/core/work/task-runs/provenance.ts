import type { Principal } from '@koda/contracts/principal';
import { PermissionModeSchema } from '@koda/contracts/entities/common';
import type { ModeCapInput, RunProvenance } from '../../engine';
import type { TaskRow } from '../board';
import type { EngineRun, TaskRunDeps } from './ports';

/** Who a run of a task answers for, and what limits it (L17 §5.13, L09 §5.6.3). */

/** A person, whose start is the consent, or the lead's answer to that person's question. */
export type Starter =
  { kind: 'person'; principal: Principal } | { kind: 'routing'; run: EngineRun };

const AUTO: ModeCapInput = { mode: 'auto-edit', from: 'origin' };

function originCap(task: TaskRow): ModeCapInput | null {
  if (task.origin_mode_cap === null) return null;
  // A mode this version cannot read must not leave the run without a limit.
  const mode = PermissionModeSchema.safeParse(task.origin_mode_cap);
  return { mode: mode.success ? mode.data : 'ask', from: 'origin' };
}

const base = (task: TaskRow, principal: Principal): RunProvenance => ({
  trigger: 'task',
  purpose: 'chat',
  principal,
  unattended: false,
  instructionSource: 'owner',
  modeCap: null,
  chainDepth: task.chain_depth,
  depth: 0,
  parentRunId: null,
  rootRunId: null,
  retryOfRunId: null,
  taskId: task.id,
  automationRunId: null,
  lenderRunId: null,
});

/**
 * A person's start uses the mode of the assignee. Only a task of a tracker keeps its cap then: the
 * instruction itself was written by a third party (AC 54).
 */
export const personRun = (task: TaskRow, principal: Principal): RunProvenance => ({
  ...base(task, principal),
  modeCap: task.source === 'koda' ? null : AUTO,
});

/** The question to the lead: the person's own run, never freer than the task. */
export const routingRun = (task: TaskRow, principal: Principal): RunProvenance => ({
  ...base(task, principal),
  purpose: 'routing',
  modeCap: originCap(task),
});

/** The assignee starts because the lead chose it, for the person who asked the lead. */
export function routedRun(deps: TaskRunDeps, task: TaskRow, routing: EngineRun): RunProvenance {
  const run = { ...base(task, routing.principal), modeCap: originCap(task) };
  if (task.origin_source !== 'agent') return { ...run, unattended: routing.unattended };
  const root = task.origin_root_run_id && deps.engine.run(task.origin_root_run_id);
  return {
    ...run,
    instructionSource: 'agent',
    // Without the run that caused it nobody can say that a person was watching.
    unattended: root ? root.unattended || routing.unattended : true,
  };
}

/** The two limits on starts that no person made (L09 §5.6.3 rule 3). */
export function overLimit(deps: TaskRunDeps, task: TaskRow): boolean {
  if (task.chain_depth > deps.limits.chainDepth()) return true;
  if (task.origin_source !== 'agent' || task.origin_root_run_id === null) return false;
  const tasks = deps.board.reads.ofOriginRoot(task.origin_root_run_id);
  return deps.engine.systemStarts(tasks) >= deps.limits.startsPerRoot();
}
