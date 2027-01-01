import type { Approvals, KillSwitch } from '../../guardrails';
import type { ToolCallOutcome, ToolScope } from '../ports';
import type { ToolCtx, ToolResult, UntrustedMark } from '../registry/spec';
import { stripAnsi } from '../truncate/truncate';
import { event, setStatus, readCall } from './calls';
import type { ExecOutcome } from './execute';
import { finishCall, type FinishDeps } from './finish';
import type { PreparedCall } from './prepare';
import { outcomeUnknownOptions, REMOTE_NOTICE, terminatedNotice } from './unknown';

/** How an executed call ends (L08 §4.1 by cause and set; §6 "What the model gets"). */

export interface ConcludeDeps extends FinishDeps {
  approvals: Approvals;
  killSwitch: KillSwitch;
  /** False when the call's exact args are not kept: `run_again` is not offered (N7). */
  replayable?(stepId: string): boolean;
}

type Call = { runId: string; stepId: string; sessionId: string; agentId: string };

const EMPTY_DETAILS = { rows: [], external: false, global: false };

/** The card row that says why an answered `run_again` did not run (L08 §5.6 "Replay"). */
export const RUN_AGAIN_REFUSED_LABEL = 'approvals.outcomeUnknown.runAgainRefused';

/**
 * Marks a running call `unknown` and raises its `outcome_unknown` approval. `refused`: a
 * `run_again` that could not run (its code is shown on the new card; adv-m3 round 2 tools N7).
 * `run_again` is offered only while the call's exact args are kept.
 */
export function markUnknown(
  deps: Pick<ConcludeDeps, 'db' | 'log' | 'clock' | 'replayable'> & {
    approvals: Pick<Approvals, 'raise'>;
  },
  call: Omit<Call, 'agentId'>,
  executor: 'koda' | 'runtime',
  refused?: string,
) {
  const app = readCall(deps.db, call.stepId)?.view_kind === 'mcp-app';
  const replayable = !app && (deps.replayable?.(call.stepId) ?? true);
  const options = outcomeUnknownOptions(executor).filter((o) => o !== 'run_again' || replayable);
  const details =
    refused === undefined
      ? EMPTY_DETAILS
      : { ...EMPTY_DETAILS, rows: [{ labelKey: RUN_AGAIN_REFUSED_LABEL, value: refused }] };
  deps.db.writeDurable((tx) => {
    const { approvalId } = deps.approvals.raise(
      {
        kind: 'outcome_unknown',
        ...(app ? { mcpApp: true as const } : {}),
        runId: call.runId,
        stepId: call.stepId,
        details,
        options,
        reasonCodes: [],
      },
      tx,
    );
    setStatus(deps.log, tx, call.stepId, 'unknown', deps.clock.now(), { approval_id: approvalId });
    event(deps.log, tx, call, 'tool.unknown', { stepId: call.stepId, runId: call.runId });
  });
  return { status: 'unknown' as const, modelResult: '', errorCode: 'run.outcome_unknown' };
}

/**
 * The mark of output that reached the model on a failed, timed-out or cancelled call (L08 §5.5,
 * AC 24; adv-m3 tools #5): a tool that always taints marks any partial output; any other tool
 * marks what its executor reported while it ran (a shell unsandboxed or one that reached the
 * network). No partial output: nothing remote reaches the model, nothing is marked.
 */
function partialMark(
  prepared: PreparedCall,
  partial: string,
  reported: UntrustedMark | null,
): UntrustedMark | null {
  if (partial === '') return null;
  if (prepared.spec.taints === true) return { source: prepared.spec.name, origin: prepared.target };
  return reported;
}

async function finishDynamic(
  deps: ConcludeDeps,
  call: Call,
  prepared: PreparedCall,
  result: ToolResult,
  text: string,
) {
  const errorCode = result.isError ? 'mcp.tool_error' : null;
  const accountId = prepared.dynamic?.accountId;
  const final = await finishCall(deps, {
    call,
    maxTokens: prepared.spec.maxResultTokens,
    selfLimited: false,
    status: errorCode ? 'failed' : 'done',
    errorCode,
    text,
    untrusted: { source: 'mcp', origin: prepared.spec.name },
    alsoInTx(tx) {
      if (!errorCode && result.blocks?.length) deps.log.recordBlocks?.(tx, call, result.blocks);
    },
    event: errorCode
      ? { type: 'tool.failed', payload: { errorCode } }
      : { type: 'tool.finished', payload: accountId ? { integrationAccountId: accountId } : {} },
  });
  return result.blocks?.length ? { ...final, blocks: result.blocks } : final;
}

export async function conclude(
  deps: ConcludeDeps,
  call: Call,
  prepared: PreparedCall,
  scope: ToolScope,
  outcome: ExecOutcome,
): Promise<ToolCallOutcome> {
  const base = {
    call,
    maxTokens: prepared.spec.maxResultTokens,
    selfLimited: false,
    untrusted: null,
  };
  if (outcome.kind === 'result') {
    const { result } = outcome;
    const text =
      result.text ??
      (typeof result.output === 'string' ? result.output : JSON.stringify(result.output));
    if (prepared.dynamic) return finishDynamic(deps, call, prepared, result, text);
    const ctx: ToolCtx = {
      ...call,
      signal: new AbortController().signal,
      scope,
      clock: deps.clock,
      emitOutput: () => undefined,
    };
    const taints =
      typeof prepared.spec.taints === 'function'
        ? prepared.spec.taints(prepared.input, result, ctx)
        : prepared.spec.taints;
    const untrusted =
      result.untrusted !== undefined
        ? result.untrusted
        : taints
          ? { source: prepared.spec.name, origin: prepared.target }
          : null;
    const { group } = prepared.spec;
    const cards =
      group === 'tasks' ||
      group === 'delegation' ||
      (group === 'forge' && prepared.operation?.accountId);
    const blocks = cards ? result.blocks : undefined;
    const final = await finishCall(deps, {
      ...base,
      status: 'done',
      errorCode: null,
      text,
      selfLimited: result.selfLimited ?? false,
      untrusted,
      extra: {
        added: result.added ?? null,
        removed: result.removed ?? null,
        exitCode: result.exitCode ?? null,
        viewKind: result.viewKind ?? null,
      },
      alsoInTx(tx) {
        prepared.onFinish?.(tx);
        if (blocks?.length) deps.log.recordBlocks?.(tx, call, blocks);
      },
      event: {
        type: 'tool.finished',
        payload: prepared.operation?.accountId
          ? { integrationAccountId: prepared.operation.accountId }
          : {},
      },
    });
    return blocks?.length ? { ...final, blocks } : final;
  }
  // Partial output is shown as the tool printed it, without terminal escapes (L08 §5.4).
  const partial = stripAnsi(outcome.partial);
  const untrusted = partialMark(prepared, partial, outcome.untrusted);
  const seconds = Math.round(outcome.elapsedMs / 1000);
  const endTerminated = () =>
    finishCall(deps, {
      ...base,
      untrusted,
      status: 'cancelled',
      errorCode: 'tool.terminated',
      text: `${partial}\n${terminatedNotice(seconds)}`,
      event: { type: 'tool.cancelled', payload: { reason: 'terminated' } },
    });
  if (outcome.kind === 'error') {
    const code = outcome.error.code;
    // A host was away and its command was ended when it came back (L24b §4.2, R52).
    const terminated = code === 'tool.terminated';
    if (prepared.unknownSet === 'remote-effect' && (terminated || code === 'run.outcome_unknown'))
      return markUnknown(deps, call, 'koda');
    if (prepared.unknownSet === 'process' && terminated) return endTerminated();
    const detail = outcome.error.detail ? `: ${outcome.error.detail}` : '';
    return finishCall(deps, {
      ...base,
      untrusted,
      status: 'failed',
      errorCode: code,
      text: `Error ${code}${detail}${partial ? `\n${partial}` : ''}`,
      event: { type: 'tool.failed', payload: { errorCode: code } },
    });
  }
  if (
    prepared.unknownSet === 'remote-effect' ||
    (prepared.unknownSet === 'home-effect' && !outcome.refused)
  )
    return markUnknown(deps, call, 'koda');
  if (prepared.unknownSet === 'process') return endTerminated();
  if (outcome.cause === 'timeout') {
    const notice = prepared.classes.includes('execute') ? `\n${REMOTE_NOTICE}` : '';
    return finishCall(deps, {
      ...base,
      untrusted,
      status: 'failed',
      errorCode: 'tool.timeout',
      text: `Error tool.timeout after ${seconds} s\n${partial}${notice}`,
      event: { type: 'tool.failed', payload: { errorCode: 'tool.timeout' } },
    });
  }
  return finishCall(deps, {
    ...base,
    untrusted,
    status: 'cancelled',
    errorCode: null,
    text: `Cancelled (${outcome.cause}).${partial ? `\n${partial}` : ''}`,
    event: { type: 'tool.cancelled', payload: { reason: outcome.cause } },
  });
}
