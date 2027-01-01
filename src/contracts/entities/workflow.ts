import * as z from 'zod';
import { idSchema } from '../schemas/ids';

/**
 * The team's workflow (L17 §2.4, §5.6): the states a task moves through, the labels it can carry
 * and the rules that move it. `views/work.ts` stays the UI's vocabulary; `m7-entities.test.ts`
 * checks that these schemas produce it.
 */

export const TASK_STATUSES = [
  'backlog',
  'needs-you',
  'planned',
  'in-progress',
  'in-review',
  'done',
  'cancelled',
] as const;
/** The kind of a state. Built-in states use the kind as their id. */
export const TaskStatusSchema = z.enum(TASK_STATUSES);

/** L17 §2.4, §5.6 bounds. The counts have their own error codes, so the Core checks them. */
export const WORKFLOW_LIMITS = {
  states: 50,
  statesPerKind: 20,
  stateNameMax: 40,
  descriptionMax: 200,
  labels: 200,
  labelNameMax: 40,
  groupNameMax: 40,
} as const;

/** A built-in state (its kind) or one the team added (`wfs_`). */
export const WorkflowStateIdSchema = z.union([TaskStatusSchema, idSchema('wfs')]);
export const LabelIdSchema = idSchema('lbl');
/** OKLCH hue in degrees. */
export const HueSchema = z.int().min(0).max(359);
export const LabelNameSchema = z.string().trim().min(1).max(WORKFLOW_LIMITS.labelNameMax);
export const WorkflowTextSchema = z.string().max(WORKFLOW_LIMITS.descriptionMax);

export const WorkflowStateSchema = z.strictObject({
  id: WorkflowStateIdSchema,
  /** Absent on a built-in state nobody renamed: the client shows its translated name. */
  name: z.string().min(1).max(WORKFLOW_LIMITS.stateNameMax).optional(),
  category: TaskStatusSchema,
  /** `null` draws the state in the neutral grey. */
  hue: HueSchema.nullable(),
  description: WorkflowTextSchema.optional(),
});

export const TaskLabelSchema = z.strictObject({
  id: LabelIdSchema,
  name: z.string().min(1).max(WORKFLOW_LIMITS.labelNameMax),
  hue: HueSchema,
  description: WorkflowTextSchema.optional(),
  group: z.string().min(1).max(WORKFLOW_LIMITS.groupNameMax).optional(),
});

export const WORKFLOW_TRIGGERS = [
  'agent-started',
  'agent-question',
  'agent-finished',
  'agent-failed',
  'branch-created',
  'pr-draft',
  'pr-opened',
  'review-requested',
  'changes-requested',
  'pr-approved',
  'checks-failed',
  'pr-merged',
  'pr-closed',
] as const;
export const WorkflowTriggerSchema = z.enum(WORKFLOW_TRIGGERS);

export const WorkflowRuleSchema = z.strictObject({
  trigger: WorkflowTriggerSchema,
  /** `null` leaves the task where it is. */
  stateId: WorkflowStateIdSchema.nullable(),
});

/** `workflow.get` and the output of every workflow command: states in board order. */
export const TaskWorkflowSchema = z.strictObject({
  states: z.array(WorkflowStateSchema).max(WORKFLOW_LIMITS.states),
  labels: z.array(TaskLabelSchema).max(WORKFLOW_LIMITS.labels),
  rules: z.array(WorkflowRuleSchema).length(WORKFLOW_TRIGGERS.length),
});

export type TaskStatus = z.infer<typeof TaskStatusSchema>;
export type WorkflowState = z.infer<typeof WorkflowStateSchema>;
export type TaskLabel = z.infer<typeof TaskLabelSchema>;
export type WorkflowTrigger = z.infer<typeof WorkflowTriggerSchema>;
export type WorkflowRule = z.infer<typeof WorkflowRuleSchema>;
export type TaskWorkflow = z.infer<typeof TaskWorkflowSchema>;
