import type { Decision, DecisionInput } from '../../guardrails';
import type { RuntimeToolView } from '@koda/contracts/entities/runtime';
import type { ExternalStart, ExternalTurn, MediationDeps, RuntimeAnswer } from '../../runtimes';
import { canonicalJson, toolDigest, type ToolCallRequest } from '../../tools';
import { blocked, type RuntimeAccess } from './m6-bridge-access';
import type { M6BridgeDeps } from './m6-bridge';
import type { Kernel } from './types';

type Entry = {
  call: ToolCallRequest;
  approvalId: string | null;
  retry: string | null;
  reason: string;
};
export interface TurnScope {
  start: ExternalStart;
  turn: ExternalTurn;
  pid: number;
  externalId: string;
  access: RuntimeAccess;
  signal: AbortSignal;
  active(): boolean;
  remember(callId: string): void;
}

export function runtimeActions(k: Kernel, d: M6BridgeDeps, scope: TurnScope) {
  const { start, turn, access } = scope;
  const { approvals } = d.m3.safety;
  const { waits, pipeline } = d.runner();
  const tools = pipeline();
  const permissions = new Map<string, Entry>();
  // One call of a CLI can ask more than once, so an id can have several approved actions.
  const executing = new Map<string, ToolCallRequest[]>();
  const authority = {
    scope: toolDigest(
      canonicalJson([
        start.hostId,
        start.installation,
        start.credentialId,
        start.cwd,
        start.permissionMode,
      ]),
    ),
    active: () => !scope.signal.aborted && scope.active(),
    retry: (input: DecisionInput, decision: Decision) =>
      approvals.consumeRuntimeRetry(
        turn.runId,
        { toolName: input.toolName, inputHash: input.argsDigest },
        decision,
      ),
  };
  const pending = k.db.conn
    .prepare(
      `select id from approvals where step_id=? and state='pending' and blocking=1 and run_id=?`,
    )
    .pluck();
  function revoke(stepId: string) {
    if (!k.db.conn.open) return;
    const id = pending.get(stepId, turn.runId);
    if (typeof id === 'string') k.db.write((tx) => approvals.cancelRuntime(tx, id, stepId));
  }
  function record(input: DecisionInput, decision: Decision, callId: string, view: RuntimeToolView) {
    scope.remember(callId);
    const { call, approvalId, retry } = tools.runtimePermission(
      authority,
      input,
      decision,
      callId,
      view,
    );
    const entry = { call, approvalId, retry, reason: 'not_exposed' };
    permissions.set(input.stepId, entry);
    return entry;
  }
  const ask: MediationDeps['ask'] = async (input, decision, signal, id, view) => {
    const entry = record(input, decision, id, view);
    if (!entry.approvalId) return entry.retry !== null;
    const cancel = () => revoke(input.stepId);
    signal.addEventListener('abort', cancel, { once: true });
    try {
      const answer = await waits.wait(entry.approvalId, signal);
      if (answer === 'allow-once' || answer === 'always-allow') return true;
      entry.reason =
        answer === 'expired'
          ? 'approval_expired'
          : answer === 'cancelled'
            ? 'superseded'
            : 'user_denied';
      return false;
    } finally {
      signal.removeEventListener('abort', cancel);
      cancel();
    }
  };
  function settle(stepId: string, id: string, allowed: boolean) {
    const entry = permissions.get(stepId);
    if (!entry) return false;
    permissions.delete(stepId);
    if (!allowed || !authority.active()) {
      tools.runtimeStatus(entry.call, 'denied', entry.reason);
      return false;
    }
    if (!tools.runtimeStatus(entry.call, 'running')) return false;
    executing.set(id, [...(executing.get(id) ?? []), entry.call]);
    return true;
  }
  async function run(call: ToolCallRequest, parent: AbortSignal): Promise<RuntimeAnswer> {
    const revoked = new AbortController();
    const signal = AbortSignal.any([parent, scope.signal, revoked.signal]);
    const visible = () => access.tools(turn.runId).some((t) => t.name === call.toolName);
    const active = () => !signal.aborted && authority.active() && visible();
    if (!active()) throw blocked();
    const off = k.bus.on('feed.appended', () => {
      try {
        if (!active()) revoked.abort();
      } catch {
        revoked.abort();
      }
    });
    const cancel = () => revoke(call.stepId);
    signal.addEventListener('abort', cancel, { once: true });
    try {
      const output = await tools.runRuntime(call, signal, { ...authority, active });
      // The pipeline says in the words for the model why a call did not go through. An agent that
      // reads only a code guesses, and tells the person something that did not happen (R5854).
      if (revoked.signal.aborted) return { ok: false, text: 'Error guardrail.denied: not_exposed' };
      if (signal.aborted || !authority.active()) throw blocked();
      if (output.status === 'done') return { ok: true, text: output.modelResult };
      const text = output.modelResult || `Error ${output.errorCode ?? 'run.outcome_unknown'}`;
      return { ok: false, text };
    } finally {
      off();
      signal.removeEventListener('abort', cancel);
      cancel();
    }
  }
  return {
    ask,
    settle,
    run,
    audit: record,
    finished(id: string, ok: boolean, message?: string) {
      const calls = executing.get(id);
      if (!calls) return;
      if (!scope.active()) throw blocked();
      const open = calls.filter((call) =>
        ok ? !tools.runtimeStatus(call, 'done') : !tools.runtimeStatus(call, 'failed', message),
      );
      if (open.length) executing.set(id, open);
      else executing.delete(id);
    },
    close() {
      for (const [stepId, entry] of permissions) {
        revoke(stepId);
        tools.runtimeStatus(entry.call, 'denied', 'superseded');
      }
      for (const call of [...executing.values()].flat()) tools.runtimeStatus(call, 'cancelled');
      permissions.clear();
      executing.clear();
    },
  };
}
