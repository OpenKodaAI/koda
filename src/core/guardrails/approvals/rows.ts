import { SkillIdSchema } from '@koda/contracts/entities/skills';
import * as z from 'zod';
import {
  ApprovalAnswerSchema,
  ApprovalDetailSchema,
  ApprovalKindSchema,
  ApprovalSchema,
  type Approval,
  type ApprovalDetails,
  type ApprovalKind,
} from '@koda/contracts/entities/approval';
import { ReasonCodeSchema, RuleFieldsSchema } from '@koda/contracts/entities/guardrails';
import { ToolClassSchema } from '@koda/contracts/entities/tool';
import { toIso } from '../../kernel';
import type { Principal } from '@koda/contracts/principal';
import type { ApprovalsContext } from './context';
import { canReplay, isNonTerminal } from './kinds';
import { challengeOf } from './remote-call';

/**
 * The `approvals` row (L09 §2.2) and its `ApprovalView` (§3.1). `details` is stored as the JSON
 * array of card rows the table names; the reserved flags travel as rows with the reserved label
 * keys below and are lifted back into `external`, `global` and `warning` when read.
 */

export const APPROVAL_COLUMNS = `id, kind, answerable_by, blocking, run_id, session_id,
  conversation_id, message_id, step_id, agent_id, tool_name, classes, reason_codes, target, subject_ref,
  details, options, always_offered, proposed_rule, unattended, state, requested_at, expires_at,
  answered_at, answered_by, answer, resolution_reason, rule_id, session_grant,
  requesting_device_id, host_id`;

export interface ApprovalRow {
  id: string;
  kind: string;
  answerable_by: string;
  blocking: number;
  run_id: string | null;
  session_id: string | null;
  conversation_id: string | null;
  message_id: string | null;
  step_id: string | null;
  agent_id: string | null;
  tool_name: string | null;
  classes: string;
  reason_codes: string;
  target: string | null;
  subject_ref: string | null;
  details: string;
  options: string;
  always_offered: number;
  proposed_rule: string | null;
  unattended: number;
  state: string;
  requested_at: number;
  expires_at: number | null;
  answered_at: number | null;
  answered_by: string | null;
  answer: string | null;
  resolution_reason: string | null;
  rule_id: string | null;
  session_grant: number;
  /** `remote_call`: the device that asks. */
  requesting_device_id: string | null;
  /** A copy of an approval of this host (L24b §4.7). */
  host_id: string | null;
}

/** These rows are marks of this Core, not lines of a card. */
export const FLAG_PREFIX = 'approval.flag.';
export const FLAG_PIN_LIMIT = 'approval.flag.pinLimit';
const FLAG_NO_SANDBOX = 'approval.flag.noSandbox';
export const FLAG_EXTERNAL = 'approval.flag.external';
export const FLAG_GLOBAL = 'approval.flag.global';

/** Card rows plus flags as the stored JSON array. */
export function detailsToJson(details: ApprovalDetails): string {
  const rows = details.rows.filter(
    (r) => r.labelKey !== FLAG_PIN_LIMIT && r.labelKey !== FLAG_NO_SANDBOX,
  );
  if (details.noSandbox) rows.push({ labelKey: FLAG_NO_SANDBOX, value: 'true' });
  if (details.external) rows.push({ labelKey: FLAG_EXTERNAL, value: 'true' });
  if (details.global) rows.push({ labelKey: FLAG_GLOBAL, value: 'true' });
  return JSON.stringify(rows);
}

const StoredDetails = z.array(ApprovalDetailSchema);

function detailsFromJson(text: string): ApprovalDetails {
  const rows = StoredDetails.parse(JSON.parse(text));
  return {
    rows: rows.filter(
      (r) =>
        r.labelKey !== FLAG_EXTERNAL &&
        r.labelKey !== FLAG_GLOBAL &&
        r.labelKey !== FLAG_PIN_LIMIT &&
        r.labelKey !== FLAG_NO_SANDBOX,
    ),
    ...(rows.some((r) => r.labelKey === FLAG_PIN_LIMIT)
      ? { warning: 'memory.pin_limit' as const }
      : {}),
    ...(rows.some((r) => r.labelKey === FLAG_NO_SANDBOX) ? { noSandbox: true as const } : {}),
    external: rows.some((r) => r.labelKey === FLAG_EXTERNAL),
    global: rows.some((r) => r.labelKey === FLAG_GLOBAL),
  };
}

const json = <T extends z.ZodType>(schema: T, text: string): z.infer<T> =>
  schema.parse(JSON.parse(text));

type ReplayContext = Pick<ApprovalsContext, 'runs' | 'calls'>;
type ViewContext = ReplayContext & Pick<ApprovalsContext, 'remoteCalls'>;

/** L06 §5.5 retains the decision after Stop, but a final run cannot resume or expire. */
export function blockingRun(ctx: Pick<ApprovalsContext, 'runs'>, row: ApprovalRow): string | null {
  if (row.blocking !== 1 || !row.run_id) return null;
  if (row.kind === 'outcome_unknown' && !isNonTerminal(ctx.runs.facts(row.run_id)?.status))
    return null;
  return row.run_id;
}

/** A pending card can outlive its run. Preserve the historical options of settled approvals. */
export function currentOptions(ctx: ReplayContext, row: ApprovalRow) {
  const options = json(z.array(ApprovalAnswerSchema), row.options);
  // The host knows its own calls.
  if (row.host_id !== null) return options;
  if (row.state !== 'pending' || !options.includes('run_again')) return options;
  const status = row.run_id === null ? undefined : ctx.runs.facts(row.run_id)?.status;
  return canReplay(ctx.calls, row.step_id, status)
    ? options
    : options.filter((answer) => answer !== 'run_again');
}

/**
 * What the person answered. A grant for the session is an `allow-once` with a mark (R4585), so all
 * that waits for the row goes on as with a plain yes.
 */
export function answerOf(row: Pick<ApprovalRow, 'answer' | 'session_grant'>): string | null {
  return row.session_grant === 1 ? 'allow-session' : row.answer;
}

/**
 * The row as the contract's `ApprovalView`; a row the contract rejects is a Core bug. `viewer` is who
 * reads it: a device that may confirm its own call gets the challenge for it.
 */
export function toApproval(ctx: ViewContext, row: ApprovalRow, viewer?: Principal): Approval {
  const deviceChallenge = challengeOf(ctx, row, viewer);
  const skill = row.kind === 'skill.write' ? SkillIdSchema.safeParse(row.subject_ref) : undefined;
  return ApprovalSchema.parse({
    ...(skill?.success ? { skillId: skill.data } : {}),
    ...(deviceChallenge ? { deviceChallenge } : {}),
    id: row.id,
    kind: row.kind,
    state: row.state,
    answerableBy: row.answerable_by,
    blocking: row.blocking === 1,
    runId: row.run_id,
    ...(row.host_id === null ? {} : { hostId: row.host_id }),
    sessionId: row.session_id,
    conversationId: row.conversation_id,
    messageId: row.message_id,
    stepId: row.step_id,
    agentId: row.agent_id,
    toolName: row.tool_name,
    classes: json(z.array(ToolClassSchema), row.classes),
    reasonCodes: json(z.array(ReasonCodeSchema), row.reason_codes),
    target: row.target,
    details: detailsFromJson(row.details),
    options: currentOptions(ctx, row),
    alwaysOffered: row.always_offered === 1,
    proposedRule: row.proposed_rule === null ? null : json(RuleFieldsSchema, row.proposed_rule),
    unattended: row.unattended === 1,
    requestedAt: toIso(row.requested_at),
    expiresAt: row.expires_at === null ? null : toIso(row.expires_at),
    answeredAt: row.answered_at === null ? null : toIso(row.answered_at),
    answeredBy: row.answered_by,
    answer: answerOf(row),
    resolutionReason: row.resolution_reason,
    ruleId: row.rule_id,
  });
}

/** The row's kind, checked against the contract enum. */
export function kindOf(row: Pick<ApprovalRow, 'kind'>): ApprovalKind {
  return ApprovalKindSchema.parse(row.kind);
}
