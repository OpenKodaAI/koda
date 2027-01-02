import type { ApprovalDetails } from '@koda/contracts/entities/approval';
import type { DecisionExplain, EnforcementView } from '@koda/contracts/entities/guardrails';
import {
  ENFORCEMENT_MATRIX,
  RUNTIME_KINDS,
  type RuntimeKind,
} from '@koda/contracts/entities/runtime';
import type { Id } from '@koda/contracts/ids';
import type { SecretRedactor } from '../../secrets';
import type { CallFacts, Evaluation } from '../decide/types';

/**
 * The views G derives from an evaluation: the approval card rows (L09 §5.8), the `explain` result
 * (§3.1) and the enforcement view of an agent's runtime (L05 §5.9).
 */

const MAX_ROWS = 20;
const MAX_VALUE = 2_000;

/** `guardrails.detail.<row>`: renderer strings (listed in the package report). */
export const detailKey = (
  row: 'tool' | 'target' | 'command' | 'folder' | 'url' | 'recipient' | 'nonAtomicHead',
): string => `guardrails.detail.${row}`;

/** Rules must match the exact target. A redacted proposal would grant something else. */
export function displayEvaluation(
  call: CallFacts,
  e: Evaluation,
  redactor: SecretRedactor,
): Evaluation {
  if (!e.alwaysOffered && !e.proposedRule) return e;
  const sources = [call.command?.line, call.recipient?.target, ...call.urls, ...e.targets];
  const hidden = sources.some((value) => value !== undefined && redactor.containsSecret(value));
  if (
    hidden ||
    JSON.stringify(redactor.redactValue(e.proposedRule)) !== JSON.stringify(e.proposedRule)
  )
    return { ...e, alwaysOffered: false, proposedRule: null };
  return e;
}

export function approvalDetails(
  call: CallFacts,
  e: Evaluation,
  { external, confined }: { external: boolean; confined: boolean },
  redactor: SecretRedactor,
): ApprovalDetails {
  // Clipping first can split a pattern and expose its prefix, including on a Retry card.
  const cut = (value: string) => {
    const { text } = redactor.redact(value);
    return text.length > MAX_VALUE ? `${text.slice(0, MAX_VALUE - 1)}…` : text;
  };
  const rows: ApprovalDetails['rows'] = call.about?.map((row) => ({
    ...row,
    value: cut(row.value),
  })) ?? [{ labelKey: detailKey('tool'), value: cut(call.toolName) }];
  if (call.git) rows.push({ labelKey: detailKey('target'), value: cut(call.git.target) });
  if (call.toolName === 'pr_merge' && call.git?.nonAtomicHead)
    rows.push({ labelKey: detailKey('nonAtomicHead'), value: cut(call.git.nonAtomicHead) });
  if (call.command) {
    // A variable of the call counts as an assignment before the command. Its value can be anything.
    const set = (call.command.env ?? []).map((name) => `${name}=… `).join('');
    rows.push({ labelKey: detailKey('command'), value: cut(set + call.command.line) });
    if (call.command.cwd)
      rows.push({ labelKey: detailKey('folder'), value: cut(call.command.cwd) });
  }
  for (const url of call.urls) rows.push({ labelKey: detailKey('url'), value: cut(url) });
  if (call.recipient)
    rows.push({ labelKey: detailKey('recipient'), value: cut(call.recipient.target) });
  for (const target of e.targets) rows.push({ labelKey: detailKey('target'), value: cut(target) });
  return {
    rows: rows.slice(0, MAX_ROWS),
    // §5.10: every question about a command says that nothing holds it.
    ...(!confined && e.classes.includes('execute') ? { noSandbox: true as const } : {}),
    external,
    global:
      call.protectedRecord?.global === true ||
      (e.proposedRule !== null && (e.proposedRule.agentId ?? null) === null),
  };
}

export function explainView(e: Evaluation): DecisionExplain {
  return {
    decision: e.decision,
    reasons: e.reasons.slice(0, 16),
    ...(e.ruleId ? { ruleId: e.ruleId as Id<'rul'> } : {}),
    alwaysOffered: e.alwaysOffered,
    ...(e.proposedRule ? { proposedRule: e.proposedRule } : {}),
  };
}

const isRuntime = (value: string): value is RuntimeKind =>
  (RUNTIME_KINDS as readonly string[]).includes(value);

/**
 * The composed runtime policy supplies the CLI rows (AC 34). Without that policy the static
 * view cannot attest to mediation and must require both acknowledgements.
 */
export function enforcementView(
  agentId: Id<'agt'>,
  runtime: string,
  target: string,
): EnforcementView {
  const rows = isRuntime(runtime) ? ENFORCEMENT_MATRIX[runtime] : undefined;
  if (!rows) {
    return {
      agentId,
      runtime,
      target,
      rows: [],
      guarantee: 'none',
      fullAccess: { ackRequired: true, unenforced: [] },
      external: { ackRequired: true, unenforced: [] },
    };
  }
  const unenforced = rows.filter((row) => row.level !== 'M');
  return {
    agentId,
    runtime,
    target,
    rows: [...rows],
    guarantee: unenforced.length === 0 ? 'full' : 'partial',
    fullAccess: { ackRequired: unenforced.length > 0, unenforced },
    external: { ackRequired: unenforced.length > 0, unenforced },
  };
}
