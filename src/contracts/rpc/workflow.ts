import { oc } from '@orpc/contract';
import * as z from 'zod';
import {
  HueSchema,
  LabelIdSchema,
  LabelNameSchema,
  TaskStatusSchema,
  TaskWorkflowSchema,
  WORKFLOW_LIMITS,
  WorkflowStateIdSchema,
  WorkflowTextSchema,
  WorkflowTriggerSchema,
} from '../entities/workflow';
import { commandInput, commandResult } from './common';

/**
 * `workflow.*` (L17 §3.1, §3.3, §5.6): states, labels and the rules that move tasks. Every command
 * answers with the whole workflow. An unknown label answers `rpc.not_found`. Metadata: `work-meta.ts`.
 */

const workflow = commandResult(TaskWorkflowSchema);
const StateName = z.string().trim().min(1).max(WORKFLOW_LIMITS.stateNameMax);
const label = {
  name: LabelNameSchema,
  hue: HueSchema,
  description: WorkflowTextSchema.optional(),
  /** `''` takes the label out of its group. */
  group: z.string().trim().max(WORKFLOW_LIMITS.groupNameMax).optional(),
};

export const workflowContract = {
  get: oc.input(z.strictObject({})).output(TaskWorkflowSchema),
  /** Errors: `workflow.state_limit`, `workflow.duplicate_name`, `workflow.state_reserved` (`needs-you`). */
  addState: oc
    .input(
      commandInput({
        category: TaskStatusSchema,
        name: StateName,
        description: WorkflowTextSchema.optional(),
        hue: HueSchema.nullable(),
      }),
    )
    .output(workflow),
  /** Errors: `tasks.invalid_state`, `workflow.duplicate_name`, `workflow.state_reserved`. */
  updateState: oc
    .input(
      commandInput({
        id: WorkflowStateIdSchema,
        name: StateName.optional(),
        description: WorkflowTextSchema.optional(),
        hue: HueSchema.nullable().optional(),
      }),
    )
    .output(workflow),
  /** Within its kind; `beforeId` null puts it last. Errors: `tasks.invalid_state`, `workflow.cross_category`. */
  reorderState: oc
    .input(commandInput({ id: WorkflowStateIdSchema, beforeId: WorkflowStateIdSchema.nullable() }))
    .output(workflow),
  /**
   * Its tasks move to `moveToId`. Errors: `tasks.invalid_state`, `workflow.last_state_of_kind`,
   * `workflow.state_reserved`, `workflow.cross_category`.
   */
  removeState: oc
    .input(commandInput({ id: WorkflowStateIdSchema, moveToId: WorkflowStateIdSchema }))
    .output(workflow),
  /** Errors: `workflow.label_duplicate`, `workflow.label_limit`. */
  addLabel: oc.input(commandInput(label)).output(workflow),
  /** Errors: `rpc.not_found`, `workflow.label_duplicate`. */
  updateLabel: oc.input(commandInput({ id: LabelIdSchema, ...label })).output(workflow),
  removeLabel: oc.input(commandInput({ id: LabelIdSchema })).output(workflow),
  /**
   * `null` turns the rule off. Errors: `tasks.invalid_state`, `workflow.unknown_trigger` (a trigger
   * this Core does not know; one outside the contract is `rpc.invalid_input`).
   */
  setRule: oc
    .input(
      commandInput({ trigger: WorkflowTriggerSchema, stateId: WorkflowStateIdSchema.nullable() }),
    )
    .output(workflow),
};
