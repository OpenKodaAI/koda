import { oc } from '@orpc/contract';
import * as z from 'zod';
import { AgentIdSchema } from '../entities/agent-parts';
import {
  ConversationIdSchema,
  ConversationSchema,
  ConversationTagSchema,
} from '../entities/conversation';
import { RunIdSchema } from '../entities/session';
import {
  CHANNEL_LIMITS,
  ChannelMembersSchema,
  WORKER_LIMITS,
  WorkerIdSchema,
  WorkerSchema,
  WorkerStateSchema,
} from '../entities/workers';
import { CursorSchema, OkResultSchema, commandInput, commandResult, page } from './common';

/**
 * `channels.*` and `workers.*` (L19 §3.1, §3.2). User messages still go through `sessions.send`,
 * which routes them. An unknown conversation answers `conversation.not_found`, an unknown worker
 * `rpc.not_found`. Metadata: `team-meta.ts`.
 */

export const WORKERS_PAGE_MAX = 100;

const byConversation = { conversationId: ConversationIdSchema };
const byMember = { ...byConversation, agentId: AgentIdSchema };
const conversation = commandResult(ConversationSchema);
const byWorker = { workerId: WorkerIdSchema };
const AgentIds = z
  .array(AgentIdSchema)
  .min(1)
  .max(CHANNEL_LIMITS.members)
  .refine((ids) => new Set(ids).size === ids.length, { message: 'an agent is listed twice' });

export const channelsContract = {
  members: oc.input(z.strictObject(byConversation)).output(ChannelMembersSchema),
  /** The only way to create a channel (R4108). Errors: `channel.lead_not_member`, `channel.too_many_members`, `agent.archived`. */
  create: oc
    .input(
      commandInput({
        title: z.string().trim().min(1).max(CHANNEL_LIMITS.titleMax),
        tag: ConversationTagSchema.optional(),
        agentIds: AgentIds,
        leadAgentId: AgentIdSchema,
      }),
    )
    .output(conversation),
  /** Errors: `channel.too_many_members`, `agent.archived`. */
  addMember: oc.input(commandInput(byMember)).output(conversation),
  /** Errors: `channel.cannot_remove_lead`. */
  removeMember: oc.input(commandInput(byMember)).output(conversation),
  /** Errors: `channel.not_member`, `agent.archived`. */
  setLead: oc.input(commandInput(byMember)).output(conversation),
};

export const workersContract = {
  /** Newest first. */
  list: oc
    .input(
      z.strictObject({
        ...byConversation,
        state: WorkerStateSchema.optional(),
        cursor: CursorSchema.optional(),
      }),
    )
    .output(page(WorkerSchema, WORKERS_PAGE_MAX)),
  /** Errors: `worker.not_active`. */
  stop: oc.input(commandInput(byWorker)).output(OkResultSchema),
  /** Errors: `worker.not_stopped`, `worker.depth_limit`, `worker.delegate_limit`. */
  continue: oc
    .input(
      commandInput({
        ...byWorker,
        text: z.string().trim().min(1).max(WORKER_LIMITS.continueTextMax).optional(),
      }),
    )
    .output(commandResult(z.strictObject({ runId: RunIdSchema }))),
  /** Answers with the new worker. Errors: `channel.not_member`, `worker.final`, `agent.archived`. */
  reassign: oc
    .input(commandInput({ ...byWorker, agentId: AgentIdSchema }))
    .output(commandResult(z.strictObject(byWorker))),
  /** Errors: `worker.final`. */
  cancel: oc.input(commandInput(byWorker)).output(OkResultSchema),
};
