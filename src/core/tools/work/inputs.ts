import * as z from 'zod';
import { AGENT_LIMITS, AgentIdSchema } from '@koda/contracts/entities/agent-parts';
import { ConversationIdSchema } from '@koda/contracts/entities/conversation';
import { RoutineIdSchema } from '@koda/contracts/entities/automation-runs';
import { MessageBlockSchema } from '@koda/contracts/entities/message-blocks';
import { ModelIdSchema } from '@koda/contracts/entities/model';
import {
  SubtaskIdSchema,
  TASK_LIMITS,
  TaskDescriptionSchema,
  TaskIdSchema,
  TaskLabelsSchema,
  TaskPrioritySchema,
  TaskTitleSchema,
} from '@koda/contracts/entities/tasks';
import { CHANNEL_LIMITS, WorkerIdSchema } from '@koda/contracts/entities/workers';
import { LabelNameSchema, WorkflowStateIdSchema } from '@koda/contracts/entities/workflow';
import { CursorSchema } from '@koda/contracts/rpc/common';
import { RoutineCreateSchema } from '../meta/routine-input';

/**
 * What a model may send to the task, routine, channel and delegation tools (L08 §5.10, L19 §3.3).
 * Strict: a field that is not here, such as `payloadIsRequest` or a precheck, is refused.
 */

export const WORK_TOOL_LIMITS = {
  /** L17 §3.4. The owner counts them and answers `guardrail.denied`. */
  tasksCreatedPerRun: 20,
  /** L18 §5.15: create, update and delete together. The owner counts them. */
  routineWritesPerRun: 5,
  channelTextMax: 8_000,
  instructionMax: 8_000,
  delegateLabelMax: 60,
  reasonMax: 500,
  resultBlocksMax: 20,
  /** L19 §3.5: new agents, new channels and invitations together. The owner counts them. */
  teamWritesPerRun: 10,
  agentsPerCall: 5,
  /** Two rows of an approval card, so the person reads all of it before they say yes. */
  agentInstructionsMax: 4_000,
} as const;

const IsoTime = z.iso.datetime();
const taskFields = {
  description: TaskDescriptionSchema.optional(),
  priority: TaskPrioritySchema.optional(),
  labels: TaskLabelsSchema.optional(),
};
const Instruction = z.string().trim().min(1).max(WORK_TOOL_LIMITS.instructionMax);
const Markdown = z.string().trim().min(1).max(WORK_TOOL_LIMITS.channelTextMax);
const AgentIds = z
  .array(AgentIdSchema)
  .min(1)
  .max(CHANNEL_LIMITS.members)
  .refine((ids) => new Set(ids).size === ids.length, { message: 'an agent is listed twice' });
const byRoutine = { routine_id: RoutineIdSchema };

export const workToolInputs = {
  task_create: z.strictObject({
    title: TaskTitleSchema,
    ...taskFields,
    assignee_agent_id: AgentIdSchema.optional(),
    due_at: IsoTime.optional(),
  }),
  task_update: z.strictObject({
    task_id: TaskIdSchema,
    title: TaskTitleSchema.optional(),
    ...taskFields,
    state_id: WorkflowStateIdSchema.optional(),
    /** Null takes the agent off the task. */
    assignee_agent_id: AgentIdSchema.nullable().optional(),
    due_at: IsoTime.nullable().optional(),
    /** The whole list in order. An entry without an id is new. */
    subtasks: z
      .array(
        z.strictObject({
          id: SubtaskIdSchema.optional(),
          title: TaskTitleSchema,
          done: z.boolean(),
        }),
      )
      .max(TASK_LIMITS.subtasks)
      .optional(),
    waiting_reason: z.string().trim().min(1).max(TASK_LIMITS.waitingReasonMax).optional(),
  }),
  task_comment: z.strictObject({
    task_id: TaskIdSchema,
    text: z.string().trim().min(1).max(TASK_LIMITS.commentMax),
  }),
  task_list: z.strictObject({
    filter: z
      .strictObject({
        query: z.string().max(200).optional(),
        state_ids: z.array(WorkflowStateIdSchema).max(50).optional(),
        assignee_agent_ids: z.array(AgentIdSchema).max(200).optional(),
        priorities: z.array(TaskPrioritySchema).max(5).optional(),
        labels: z.array(LabelNameSchema).max(TASK_LIMITS.labels).optional(),
      })
      .optional(),
    cursor: CursorSchema.optional(),
  }),
  task_get: z.strictObject({ task_id: TaskIdSchema }),

  routine_list: z.strictObject({}),
  routine_create: RoutineCreateSchema,
  routine_update: RoutineCreateSchema.partial().extend(byRoutine),
  routine_delete: z.strictObject(byRoutine),
  routine_run_now: z.strictObject(byRoutine),

  channel_assign: z.strictObject({
    agentId: AgentIdSchema,
    instruction: Instruction,
    synthesize: z.boolean().optional(),
  }),
  channel_transfer: z.strictObject({ agentId: AgentIdSchema, note: Instruction }),
  channel_reply: z.strictObject({ markdown: Markdown }),
  channel_result: z.strictObject({
    markdown: Markdown,
    blocks: z.array(MessageBlockSchema).max(WORK_TOOL_LIMITS.resultBlocksMax).optional(),
  }),
  channel_cancel: z.strictObject({
    workerId: WorkerIdSchema,
    reason: z.string().trim().min(1).max(WORK_TOOL_LIMITS.reasonMax),
  }),

  delegate: z.strictObject({
    agent_id: AgentIdSchema.optional(),
    instruction: Instruction,
    label: z.string().trim().min(1).max(WORK_TOOL_LIMITS.delegateLabelMax).optional(),
    model: ModelIdSchema.optional(),
    /** `on` and `wait` count only for a run on a host; the desktop ignores them (R61, R4117). */
    on: z.enum(['host', 'desktop']).optional(),
    wait: z.boolean().default(false),
  }),

  team_list: z.strictObject({}),
  agent_create: z.strictObject({
    agents: z
      .array(
        z.strictObject({
          name: z.string().trim().min(1).max(AGENT_LIMITS.nameMax),
          role: z.string().trim().min(1).max(AGENT_LIMITS.roleMax),
          description: z.string().trim().max(AGENT_LIMITS.descriptionMax).optional(),
          instructions: z
            .string()
            .trim()
            .min(AGENT_LIMITS.instructionsMin)
            .max(WORK_TOOL_LIMITS.agentInstructionsMax),
        }),
      )
      .min(1)
      .max(WORK_TOOL_LIMITS.agentsPerCall),
  }),
  channel_create: z.strictObject({
    title: z
      .string()
      .trim()
      .min(1)
      .max(CHANNEL_LIMITS.titleMax)
      .regex(/[^#\s]/),
    agent_ids: AgentIds,
    /** Absent: the agent that makes it. */
    lead_agent_id: AgentIdSchema.optional(),
  }),
  channel_invite: z.strictObject({ conversation_id: ConversationIdSchema, agent_ids: AgentIds }),
} as const;

export type WorkToolInputs = typeof workToolInputs;
export type WorkToolName = keyof WorkToolInputs;
