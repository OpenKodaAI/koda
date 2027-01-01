import * as z from 'zod';
import { AgentIdSchema } from './agent-parts';
import { ConversationIdSchema } from './conversation';
import { RunIdSchema } from './session';

/** Channel members and the workers an agent starts (L19 §2.1, §2.3, §3.1, §4.1, §5.3). */

export const CHANNEL_LIMITS = {
  titleMax: 80,
  members: 12,
} as const;

export const WORKER_LIMITS = {
  nameMax: 60,
  summaryMax: 600,
  continueTextMax: 4_000,
  instructionMax: 8_000,
  replyMax: 8_000,
} as const;

export const ChannelRoleSchema = z.enum(['lead', 'member']);
export const ChannelMemberSchema = z.strictObject({
  agentId: AgentIdSchema,
  role: ChannelRoleSchema,
  busy: z.boolean(),
});
/** In the order of the header and the `@` menu. */
export const ChannelMembersSchema = z.array(ChannelMemberSchema).max(CHANNEL_LIMITS.members);

/** The id of the worker's first run. It stays the same across Continue. */
export const WorkerIdSchema = RunIdSchema;
export const WORKER_STATES = [
  'queued',
  'running',
  'waiting',
  'stopped',
  'finished',
  'failed',
  'cancelled',
] as const;
export const WorkerStateSchema = z.enum(WORKER_STATES);

export const WorkerSchema = z.strictObject({
  workerId: WorkerIdSchema,
  /** Its current run. */
  runId: RunIdSchema,
  /** Absent for a mentioned agent, which answers in the conversation itself. */
  workerConversationId: ConversationIdSchema.optional(),
  name: z.string().min(1).max(WORKER_LIMITS.nameMax),
  /** Absent for an anonymous worker. */
  agentId: AgentIdSchema.optional(),
  state: WorkerStateSchema,
  summary: z.string().max(WORKER_LIMITS.summaryMax).optional(),
  /** When it ended, or when it started. */
  at: z.iso.datetime(),
});

export type ChannelMember = z.infer<typeof ChannelMemberSchema>;
export type WorkerState = z.infer<typeof WorkerStateSchema>;
export type Worker = z.infer<typeof WorkerSchema>;
