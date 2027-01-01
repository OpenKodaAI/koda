import * as z from 'zod';
import { DeviceChallengeSchema } from './remote';
import { SkillIdSchema } from './skills';
import { PrincipalSchema } from '../schemas/principal';
import { idSchema } from '../schemas/ids';
import { ReasonCodeSchema, RuleFieldsSchema, RuleIdSchema } from './guardrails';
import { ToolClassSchema } from './tool';

/**
 * Approvals (L09 §4, §5.8; M3 freeze §2.1), split from `guardrails.ts`.
 * Details are message keys with params; targets are redacted; no value carries a secret.
 */

const IsoTime = z.iso.datetime();

/** L09 §5.8: the 10 approval kinds (`remote_call` declared, no producer before M10; Q7). */
export const APPROVAL_KINDS = [
  'tool',
  'instructions.write',
  'egress',
  'limit',
  'budget',
  'memory.write',
  'memory.delete',
  'skill.write',
  'remote_call',
  'outcome_unknown',
] as const;
export const ApprovalKindSchema = z.enum(APPROVAL_KINDS);

/** L09 §4.1 `approvals.state`. */
export const ApprovalStateSchema = z.enum(['pending', 'answered', 'expired', 'cancelled']);

/**
 * L09 §5.8 option ids; `ApprovalAnswer` is one of the approval's `options`. `allow-session` allows the
 * call and lasts as long as its browser or desktop session (L23 §5.5).
 */
export const ApprovalAnswerSchema = z.enum([
  'allow-once',
  'allow-session',
  'always-allow',
  'deny',
  'continue',
  'stop',
  'extend',
  'happened',
  'run_again',
  'skip',
]);

export const ResolutionReasonSchema = z.enum([
  'answered',
  'expired',
  'superseded',
  'run_stopped',
  'kill_switch',
  'agent_deleted',
  'core_restart',
]);

/** One labelled row of the card (L09 §2.2 `details`). */
export const ApprovalDetailSchema = z.object({
  labelKey: z.string().min(1).max(200),
  value: z.string().max(2_000),
});

/** Card flags: `external` (an external-runtime run, §5.6.1), `global` (rule for every agent). */
export const ApprovalDetailsSchema = z.object({
  rows: z.array(ApprovalDetailSchema).max(20),
  warning: z.literal('memory.pin_limit').optional(),
  noSandbox: z.literal(true).optional(),
  external: z.boolean(),
  global: z.boolean(),
});

/** `ApprovalView` (L09 §3.1). */
export const ApprovalSchema = z.object({
  id: idSchema('apr'),
  kind: ApprovalKindSchema,
  state: ApprovalStateSchema,
  answerableBy: z.enum(['any', 'local-desktop']),
  blocking: z.boolean(),
  runId: idSchema('run').nullable(),
  /** The host whose approval this is a copy of (L24b §5.18). Absent for one of this computer. */
  hostId: idSchema('hst').optional(),
  sessionId: idSchema('ses').nullable(),
  conversationId: idSchema('cnv').nullable(),
  messageId: idSchema('msg').nullable(),
  stepId: idSchema('stp').nullable(),
  agentId: idSchema('agt').nullable(),
  skillId: SkillIdSchema.optional(),
  toolName: z.string().max(128).nullable(),
  classes: z.array(ToolClassSchema).max(9),
  reasonCodes: z.array(ReasonCodeSchema).max(16),
  target: z.string().max(512).nullable(),
  details: ApprovalDetailsSchema,
  options: z.array(ApprovalAnswerSchema).min(1).max(5),
  alwaysOffered: z.boolean(),
  proposedRule: RuleFieldsSchema.nullable(),
  unattended: z.boolean(),
  requestedAt: IsoTime,
  expiresAt: IsoTime.nullable(),
  answeredAt: IsoTime.nullable(),
  answeredBy: PrincipalSchema.nullable(),
  answer: ApprovalAnswerSchema.nullable(),
  resolutionReason: ResolutionReasonSchema.nullable(),
  ruleId: RuleIdSchema.nullable(),
  /** `remote_call`, for the device that may confirm it by itself (L24 §5.9). */
  deviceChallenge: DeviceChallengeSchema.optional(),
});

export type ApprovalKind = z.infer<typeof ApprovalKindSchema>;
export type ApprovalState = z.infer<typeof ApprovalStateSchema>;
export type ApprovalAnswer = z.infer<typeof ApprovalAnswerSchema>;
export type ResolutionReason = z.infer<typeof ResolutionReasonSchema>;
export type ApprovalDetails = z.infer<typeof ApprovalDetailsSchema>;
export type Approval = z.infer<typeof ApprovalSchema>;
