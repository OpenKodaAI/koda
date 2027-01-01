import { oc } from '@orpc/contract';
import * as z from 'zod';
import { AgentIdSchema } from '../entities/agent-parts';
import { RoutineIdSchema } from '../entities/automation-runs';
import {
  AUTOMATION_LIMITS,
  AutomationDraftSchema,
  AutomationPatchSchema,
  RoutineSchema,
} from '../entities/automations';
import { OkResultSchema, commandInput, commandResult } from './common';

/**
 * `routines.*` (L18 §3.1, §3.2): the automations an agent owns. Everything else about one goes
 * through `automations.*` with its `rtn_` id (R4105). An unknown routine answers `rpc.not_found`.
 * Metadata: `automation-meta.ts`.
 */

const row = commandResult(RoutineSchema);

export const routinesContract = {
  list: oc
    .input(z.strictObject({ agentId: AgentIdSchema }))
    .output(z.array(RoutineSchema).max(AUTOMATION_LIMITS.automations)),
  /** Errors: as `automations.create`. */
  create: oc.input(commandInput(AutomationDraftSchema.shape)).output(row),
  /** Errors: as `automations.create`. */
  update: oc.input(commandInput({ id: RoutineIdSchema, patch: AutomationPatchSchema })).output(row),
  delete: oc.input(commandInput({ id: RoutineIdSchema })).output(OkResultSchema),
};
