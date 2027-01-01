import * as z from 'zod';
import { ErrorCodeSchema, MessageParamsSchema } from '../schemas/error';
import { idSchema } from '../schemas/ids';
import { ConversationIdSchema } from './conversation';
import { MessageIdSchema, RunIdSchema, SessionIdSchema } from './session';

/** Runs of automations and routines, and the ids both share (L18 §2.2, §3.1, §4.2). */

export const AUTOMATION_SUMMARY_MAX = 280;

const IsoTime = z.iso.datetime();
/** USD, or null when nothing is known about the cost (L21 §5.3). Never 0 for unknown. */
const Usd = z.number().min(0).nullable();

export const WorkspaceAutomationIdSchema = idSchema('aut');
export const RoutineIdSchema = idSchema('rtn');
/** Both kinds share one table: most `automations.*` accept a routine (finding F6). */
export const AutomationIdSchema = z.union([WorkspaceAutomationIdSchema, RoutineIdSchema]);
export const AutomationRunIdSchema = idSchema('arn');
export const HostIdSchema = idSchema('hst');

export const AUTOMATION_RUN_STATUSES = [
  'queued',
  'running',
  'success',
  'failed',
  'skipped',
  'cancelled',
] as const;
/** §4.2. The precheck step shows as `queued` (finding F7). */
export const AutomationRunStatusSchema = z.enum(AUTOMATION_RUN_STATUSES);
export const AutomationCauseSchema = z.enum([
  'schedule',
  'event',
  'webhook',
  'manual',
  'test',
  'catch-up',
]);
export const SkipReasonSchema = z.enum([
  'precheck',
  'unchanged',
  'no-update',
  'overlap',
  'missed',
  'rate-limit',
  'loop',
  'agent-paused',
  'kill-switch',
  'audience',
]);

export const AutomationRunSchema = z.strictObject({
  id: AutomationRunIdSchema,
  automationId: AutomationIdSchema,
  cause: AutomationCauseSchema,
  status: AutomationRunStatusSchema,
  skipReason: SkipReasonSchema.optional(),
  /** When it started, or when it was recorded if it never did. */
  startedAt: IsoTime,
  endedAt: IsoTime.nullable(),
  /** Null before it starts and for a skipped run. */
  durationSeconds: z.number().min(0).nullable(),
  /** Model text, `''` when there is none. Skip rows are worded from `skipReason`. */
  summary: z.string().max(AUTOMATION_SUMMARY_MAX),
  /** Occurrences or deliveries one summary row stands for (§5.2, §5.10). */
  missedCount: z.int().min(1).optional(),
  error: z
    .strictObject({ code: ErrorCodeSchema, params: MessageParamsSchema.optional() })
    .optional(),
  tokens: z.int().min(0).nullable(),
  billedUsd: Usd,
  /** Subscription work at API prices. Never added to `billedUsd`. */
  equivalentUsd: Usd,
  origin: z.enum(['local', 'host']),
  hostId: HostIdSchema.optional(),
  /** The run here for the same time or event: the host started it too (§5.13.3). */
  duplicateOf: AutomationRunIdSchema.optional(),
  /** Where to open it: `/chat/<conversation>?session=<id>`. */
  runId: RunIdSchema.optional(),
  sessionId: SessionIdSchema.optional(),
  conversationId: ConversationIdSchema.optional(),
  outputMessageId: MessageIdSchema.optional(),
});

export type AutomationRun = z.infer<typeof AutomationRunSchema>;
export type AutomationRunStatus = z.infer<typeof AutomationRunStatusSchema>;
export type SkipReason = z.infer<typeof SkipReasonSchema>;
