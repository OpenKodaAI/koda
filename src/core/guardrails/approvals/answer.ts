import * as z from 'zod';
import type { Approval, ApprovalAnswer } from '@koda/contracts/entities/approval';
import { RuleFieldsSchema, type RuleFields } from '@koda/contracts/entities/guardrails';
import { ToolClassSchema } from '@koda/contracts/entities/tool';
import type { UserVerification } from '@koda/contracts/entities/remote';
import { principalKind, type Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import type { ApprovalsContext } from './context';
import { resolveProposal } from './resolve';
import { DEVICE_ANSWERS } from './kinds';
import type { AnswerEffect, PreparedRule } from './ports';
import { provedByDevice, tellRemote } from './remote-call';
import {
  answerOf,
  blockingRun,
  currentOptions,
  kindOf,
  toApproval,
  type ApprovalRow,
} from './rows';

/** Classes whose allowed call records first use (§5.2 step 26, §5.8.2 item 5). */
const FIRST_USE_CLASSES = new Set(['send', 'delete', 'publish', 'computer']);
const ALLOWS: ReadonlySet<ApprovalAnswer> = new Set([
  'allow-once',
  'allow-session',
  'always-allow',
]);

export interface AnswerInput {
  approvalId: string;
  answer: ApprovalAnswer;
  ruleEdit?: RuleFields | undefined;
  /** The time of the pointer event, epoch ms. */
  clickAt?: number | undefined;
  /** The biometric proof of the device that made the call (L24 §5.9). */
  userVerification?: UserVerification | undefined;
}

export interface AnswerOutcome {
  approval: Approval;
  ruleCreated: boolean;
  warning?: 'memory.pin_limit';
  changeSeq: number;
}

function requireRow(ctx: ApprovalsContext, id: string): ApprovalRow {
  const row = ctx.store.get(id);
  if (!row) throw new KodaError('approval.not_found', { params: { id } });
  return row;
}

/** The replay of the same answer (idempotent per `(approvalId, answer)`), or the conflict. */
function settled(
  ctx: ApprovalsContext,
  row: ApprovalRow,
  answer: ApprovalAnswer,
  now: number = ctx.clock.now(),
): AnswerOutcome {
  if (row.state === 'answered' && answerOf(row) === answer) {
    const approval = toApproval(ctx, row);
    return {
      approval,
      ...(approval.details.warning ? { warning: approval.details.warning } : {}),
      ruleCreated: row.rule_id !== null,
      changeSeq: ctx.feed.head(),
    };
  }
  const due =
    row.host_id === null &&
    row.state === 'pending' &&
    row.expires_at !== null &&
    row.expires_at <= now;
  if (row.state === 'expired' || due) {
    throw new KodaError('approval.expired', { params: { id: row.id } });
  }
  throw new KodaError('approval.already_resolved', { params: { id: row.id } });
}

/** §5.8.3 and the option checks; throws before anything is prepared or written. */
function validate(
  ctx: ApprovalsContext,
  row: ApprovalRow,
  input: AnswerInput,
  p: Principal,
  proved: boolean,
  forwarded: boolean,
) {
  const local = forwarded || principalKind(p) === 'local-desktop';
  if (row.answerable_by === 'local-desktop' && !local && !proved) {
    throw new KodaError('approval.forbidden_principal', { params: { id: row.id } });
  }
  if (!local && !DEVICE_ANSWERS.has(input.answer)) {
    throw new KodaError('approval.forbidden_principal', { params: { id: row.id } });
  }
  if (input.answer === 'always-allow' && row.always_offered !== 1) {
    throw new KodaError('approval.always_not_offered', { params: { id: row.id } });
  }
  const options = currentOptions(ctx, row);
  if (!options.includes(input.answer)) {
    throw new KodaError('approval.invalid_answer', { params: { id: row.id } });
  }
  // A rule of an automation is written in its editor, never from a card (§5.14).
  if (input.ruleEdit?.automationId) {
    throw new KodaError('approval.invalid_answer', { params: { id: row.id } });
  }
  if (input.ruleEdit !== undefined && (input.answer !== 'always-allow' || row.host_id !== null)) {
    throw new KodaError('approval.invalid_answer', { params: { id: row.id } });
  }
  if (row.host_id === null && input.answer === 'run_again' && ctx.kill.isEngaged()) {
    throw new KodaError('guardrail.killed');
  }
}

/** The rule "Always allow" would create: the edited one, else the card's proposal. */
function ruleOf(row: ApprovalRow, input: AnswerInput): RuleFields | null {
  if (input.ruleEdit !== undefined) return input.ruleEdit;
  return row.proposed_rule === null ? null : RuleFieldsSchema.parse(JSON.parse(row.proposed_rule));
}

/** What the call and the run do with the answer (§5.8.2 item 5, L06 rows 9–11). */
function apply(ctx: ApprovalsContext, row: ApprovalRow, answer: ApprovalAnswer, tx: WriteTx) {
  const step = row.step_id;
  switch (row.kind) {
    case 'tool':
    case 'instructions.write':
    case 'egress':
      if (step) {
        ctx.calls.settle(
          step,
          ALLOWS.has(answer) ? { kind: 'allow' } : { kind: 'deny', reason: 'user_denied' },
          tx,
        );
      }
      break;
    case 'budget':
      if (answer === 'extend' && row.run_id) {
        const facts = ctx.runs.facts(row.run_id);
        if (facts) ctx.budgets.extendRun(facts, tx);
      }
      break;
    case 'outcome_unknown':
      if (step && (answer === 'happened' || answer === 'run_again' || answer === 'skip')) {
        ctx.calls.resolveUnknown(step, answer, tx);
      }
      break;
    default:
      break;
  }
  const runId = blockingRun(ctx, row);
  if (runId) {
    const effect: AnswerEffect = answer === 'stop' ? 'stop' : 'resume';
    ctx.runs.answered(runId, { id: row.id, kind: kindOf(row), answer }, effect, tx);
  }
}

function recordFirstUse(ctx: ApprovalsContext, row: ApprovalRow, at: number, tx: WriteTx) {
  if (!row.agent_id || !row.tool_name) return;
  const classes = z.array(ToolClassSchema).parse(JSON.parse(row.classes));
  const insert = tx.conn.prepare(
    `insert into guardrail_first_use (agent_id, tool_name, class, approval_id, at)
     values (?, ?, ?, ?, ?) on conflict do nothing`,
  );
  for (const cls of classes) {
    if (FIRST_USE_CLASSES.has(cls)) insert.run(row.agent_id, row.tool_name, cls, row.id, at);
  }
}

/** The first answer here goes to the host, and what the host makes of it comes back (L24b §4.7). */
function answerCopy(
  ctx: ApprovalsContext,
  row: ApprovalRow,
  answer: ApprovalAnswer,
  by: Principal,
): AnswerOutcome {
  const at = ctx.clock.now();
  const changeSeq = ctx.db.write((tx) => {
    if (!ctx.copyAnswered || !ctx.store.answer(tx, row.id, answer, by, at, null)) return null;
    ctx.copyAnswered(tx, row.id, answer, by, at);
    ctx.emit(tx, 'approval.resolved', by, {
      ...{ approvalId: row.id, kind: kindOf(row), answer, answeredBy: by },
      resolutionReason: 'answered',
    });
    return ctx.touch(tx, row.id);
  });
  const now = requireRow(ctx, row.id);
  if (changeSeq === null) return settled(ctx, now, answer);
  return { approval: toApproval(ctx, now), ruleCreated: false, changeSeq };
}

/**
 * `approvals.answer` (§3.2, §4.1, §5.8.2 item 5). The answer is a compare-and-set on `pending`, so
 * exactly one of two concurrent answers wins (AC 15); the same answer again is an idempotent
 * replay. "Always allow" prepares the rule through G's covered write before the transaction; when
 * the vault is not `unlocked` (or G cannot sign) it is applied as `allow-once` with
 * `ruleCreated: false` and no rule row (AC 68).
 */
export async function answerApproval(
  ctx: ApprovalsContext,
  input: AnswerInput,
  principal: Principal,
  /** The desktop has checked who it was and passes the answer on (L24b §5.18). */
  { forwarded = false }: { forwarded?: boolean } = {},
): Promise<AnswerOutcome> {
  const row = requireRow(ctx, input.approvalId);
  const proved = provedByDevice(ctx, row, principal, input.userVerification);
  if (row.state !== 'pending') return settled(ctx, row, input.answer);
  validate(ctx, row, input, principal, proved, forwarded);
  if (!forwarded && principalKind(principal) === 'local-desktop' && ctx.clickedByPerson) {
    const byPerson = await ctx.clickedByPerson(input.clickAt);
    if (!byPerson) throw new KodaError('approval.injected_input', { params: { id: row.id } });
  }

  if (row.host_id !== null) return answerCopy(ctx, row, input.answer, principal);

  let prepared: PreparedRule | null = null;
  if (input.answer === 'always-allow' && !ctx.runScoped && ctx.vault.unlocked()) {
    const rule = ruleOf(row, input);
    if (rule) {
      prepared = await ctx.rules.prepare({
        rule,
        approvalId: row.id,
        principal,
        status: principalKind(principal) === 'local-desktop' ? 'active' : 'pending_confirmation',
      });
    }
  }

  const now = ctx.clock.now();
  const committed = ctx.db.write((tx) => {
    if (!ctx.store.answer(tx, row.id, input.answer, principal, now, null)) return null;
    let ruleId: string | null = null;
    if (prepared) {
      ruleId = prepared.commit(tx);
      tx.conn.prepare('update approvals set rule_id = ? where id = ?').run(ruleId, row.id);
    }
    // A grant for one site says nothing about the tool on the next one (R4586).
    if (ALLOWS.has(input.answer) && input.answer !== 'allow-session')
      recordFirstUse(ctx, row, now, tx);
    resolveProposal(ctx, row, tx);
    apply(ctx, row, input.answer, tx);
    if (row.session_id) {
      ctx.log.append(row.session_id, { type: 'approval.resolved', approvalId: row.id }, tx);
    }
    ctx.emit(tx, 'approval.resolved', principal, {
      approvalId: row.id,
      kind: kindOf(row),
      answer: input.answer,
      answeredBy: principal,
      resolutionReason: 'answered',
    });
    tellRemote(ctx, tx, row, { answer: input.answer, by: principal });
    return { ruleId, changeSeq: ctx.touch(tx, row.id) };
  });
  if (!committed) return settled(ctx, requireRow(ctx, row.id), input.answer);
  const approval = toApproval(ctx, requireRow(ctx, row.id));
  return {
    approval,
    ...(approval.details.warning ? { warning: approval.details.warning } : {}),
    ruleCreated: committed.ruleId !== null,
    changeSeq: committed.changeSeq,
  };
}
