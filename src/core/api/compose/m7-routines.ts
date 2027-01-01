import { agentWriter, OWNER, provenanceAfter } from '../../work/board';
import {
  routineTools,
  type RoutineTools,
  type CallingRun,
  type RoutineProvenance,
} from '../../work/routines';
import type { ToolsModule } from '../../tools';
import type { buildAutomations } from './m7-automations';
import type { Tasks } from './m7-tasks';
import type { Kernel } from './types';

/** The routine tools of an agent over the automations and the run facts of the tasks (L18 §5.15). */

/** Counted on the run a person or a trigger started, so its workers share the same five. */
const WRITES = `select count(*) from tool_calls c join runs r on r.id = c.run_id
  where r.root_run_id = @root and c.step_id <> @step
    and c.tool_name in ('routine_create', 'routine_update', 'routine_delete')
    and (c.status in ('done', 'unknown')
      or (c.status = 'running'
        and c.rowid < (select rowid from tool_calls where step_id = @step)))`;

/** The rule of tasks (L17 §5.13), asked for a routine: it is always an instruction. */
function provenance(current: RoutineProvenance | null, run: CallingRun): RoutineProvenance {
  const before = current && {
    ...OWNER,
    origin_mode_cap: current.modeCap,
    chain_depth: current.chainDepth,
  };
  const after = provenanceAfter(before, agentWriter({ ...run, routesTaskId: null }), {
    kind: 'instruction',
    taskId: null,
    onlyAssignee: false,
  });
  return { modeCap: after.origin_mode_cap, chainDepth: after.chain_depth };
}

export function registerRoutineTools(
  k: Kernel,
  deps: {
    tools: ToolsModule;
    automations: ReturnType<typeof buildAutomations>;
    tasks: Pick<Tasks, 'facts' | 'maxChainDepth'>;
  },
): RoutineTools & { writes(rootRunId: string, stepId: string): number } {
  const writes = k.db.conn.prepare(WRITES).pluck();
  const made = routineTools({
    db: k.db,
    routines: deps.automations.agentRoutines,
    runs: {
      facts: deps.tasks.facts,
      writes: (root, step) => writes.get({ root, step }) as number,
    },
    provenance,
    maxChainDepth: deps.tasks.maxChainDepth,
  });
  deps.tools.registerWork(made.tools);
  return { ...made, writes: (root, step) => writes.get({ root, step }) as number };
}
