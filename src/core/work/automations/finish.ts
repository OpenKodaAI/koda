import type { SkipReason } from '@koda/contracts/entities/automation-runs';
import { AUTOMATION_SUMMARY_MAX } from '@koda/contracts/entities/automation-runs';
import type { KodaErrorCode } from '@koda/contracts/errors';
import type { WriteTx } from '../../db';
import { isKodaError } from '../../kernel';
import type { AutomationsCtx } from './context';
import type { FinalMessage, UnallowedRuntime } from './ports';
import {
  patchAutomation,
  patchRun,
  readAutomation,
  readRunRow,
  type AutomationRow,
  type RunRow,
} from './rows';

/** The end of an automation run: its row, its result and its event, together (L18 §4.2, §5.8). */

export type Outcome =
  | { status: 'success'; final: FinalMessage | null }
  | { status: 'failed'; code: KodaErrorCode; params?: Record<string, string | number> }
  | ({ status: 'skipped'; reason: SkipReason; summary?: string } & UnallowedRuntime)
  | { status: 'cancelled' };

export interface EndFacts {
  tainted?: boolean;
  activeSeconds?: number;
}

export function summaryOf(text: string): string {
  const line =
    text
      .split('\n')
      .find((part) => part.trim() !== '')
      ?.trim() ?? '';
  if (line.length <= AUTOMATION_SUMMARY_MAX) return line;
  const cut = line.slice(0, AUTOMATION_SUMMARY_MAX);
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
}

/** Where the result is posted; null when it goes to the inbox or nowhere. */
export function placeOf(
  ctx: AutomationsCtx,
  tx: WriteTx,
  automation: AutomationRow,
): string | null {
  // One that a desktop installed here reports there, whoever owns it.
  if (automation.destination_kind === 'none') return null;
  // A routine reports to its agent's own chat (§1.1).
  if (automation.owner_kind === 'agent')
    return automation.agent_id === null ? null : ctx.engine.dm(tx, automation.agent_id);
  return automation.destination_kind === 'conversation'
    ? automation.destination_conversation_id
    : null;
}

function deliver(
  ctx: AutomationsCtx,
  tx: WriteTx,
  automation: AutomationRow,
  run: RunRow,
  final: FinalMessage | null,
  tainted: boolean,
): string | null {
  if (run.cause === 'test' || !final || run.run_id === null || automation.agent_id === null)
    return null;
  const conversationId = placeOf(ctx, tx, automation);
  if (conversationId === null) return null;
  const posted = ctx.engine.deliver(tx, {
    conversationId,
    agentId: automation.agent_id,
    runId: run.run_id,
    tainted,
    messageId: final.messageId,
  });
  return posted.status === 'posted' ? posted.messageId : null;
}

function countFailure(ctx: AutomationsCtx, tx: WriteTx, automation: AutomationRow): void {
  const failures = automation.consecutive_failures + 1;
  patchAutomation(tx.conn, automation.id, { consecutive_failures: failures });
  if (automation.enabled === 1 && failures >= ctx.settings.autoPauseAfter())
    ctx.pause(tx, automation, 'failures');
}

/** False when it had ended already. */
export function endRun(
  ctx: AutomationsCtx,
  tx: WriteTx,
  runId: string,
  outcome: Outcome,
  facts: EndFacts = {},
  { post = true } = {},
): boolean {
  const run = readRunRow(tx.conn, runId);
  const automation = run && readAutomation(tx.conn, run.automation_id);
  if (!run || !automation || run.ended_at !== null) return false;
  const now = ctx.clock.now();
  const { tainted = false } = facts;
  const { status } = outcome;
  const outputId =
    status === 'success' && post ? deliver(ctx, tx, automation, run, outcome.final, tainted) : null;
  patchRun(tx.conn, runId, {
    status,
    ended_at: now,
    tainted: tainted ? 1 : 0,
    ...(facts.activeSeconds === undefined ? {} : { active_seconds: facts.activeSeconds }),
    ...(status === 'success'
      ? {
          summary: summaryOf(outcome.final?.text ?? ''),
          output_message_id: outputId,
          delivered_at: run.cause === 'test' || automation.destination_kind === 'none' ? null : now,
        }
      : {}),
    ...(status === 'failed'
      ? {
          error: JSON.stringify({
            code: outcome.code,
            ...(outcome.params ? { params: outcome.params } : {}),
          }),
        }
      : {}),
    ...(status === 'skipped'
      ? { skip_reason: outcome.reason, summary: outcome.summary ?? null }
      : {}),
  });
  const processed =
    status === 'success' || (status === 'skipped' && outcome.reason === 'no-update');
  if (processed && run.fingerprint !== null)
    patchAutomation(tx.conn, automation.id, { last_fingerprint: run.fingerprint });
  if (status === 'success') {
    patchAutomation(tx.conn, automation.id, { consecutive_failures: 0 });
    ctx.runEvent(tx, automation, runId, { kind: 'finished', status: 'success' });
  } else if (status === 'failed') {
    ctx.runEvent(tx, automation, runId, { kind: 'failed', code: outcome.code });
    countFailure(ctx, tx, automation);
  } else if (status === 'skipped') {
    ctx.runEvent(
      tx,
      automation,
      runId,
      outcome.reason === 'no-update'
        ? { kind: 'finished', status: 'skipped' }
        : { ...outcome, kind: 'skipped' },
    );
  }
  ctx.touch(tx, automation.id);
  tx.afterCommit(() => ctx.dispatch(automation.id));
  return true;
}

/**
 * Ends a run whose result may be refused by its destination. The refusal undoes the whole end, so
 * it is written again without the message, and the result goes to the inbox (§5.8).
 */
export function settle(
  ctx: AutomationsCtx,
  runId: string,
  outcome: Outcome,
  facts: EndFacts,
  also?: (tx: WriteTx) => void,
): void {
  const write = (post: boolean) =>
    ctx.db.write((tx) => {
      if (endRun(ctx, tx, runId, outcome, facts, { post })) also?.(tx);
    });
  try {
    write(true);
  } catch (error) {
    if (outcome.status !== 'success' || !isKodaError(error) || error.code === 'core.internal')
      throw error;
    ctx.logger.warn('automation result refused by its destination', { runId, code: error.code });
    write(false);
  }
}
