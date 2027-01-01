import type { ExternalKind, ExternalStart, ExternalTurn } from '../ports';

/** Retry compares operation inputs. Protocol correlation fields change on every dispatch. */
export function operationInput(kind: ExternalKind, input: Record<string, unknown>) {
  if (kind === 'codex') {
    const {
      turnId: _turn,
      threadId: _thread,
      itemId: _item,
      approvalId: _approval,
      ...operation
    } = input;
    return operation;
  }
  if (kind === 'copilot' || kind === 'acp') {
    const { toolCallId: _call, ...operation } = input;
    return operation;
  }
  return input;
}

type Pending = { start: ExternalStart; pid: number; digest: string };

/** Only the matching permission-prompt call may continue a deferred PreToolUse review. */
export function permissionPrompts() {
  const pending = new WeakMap<ExternalTurn, Map<string, Pending>>();
  return {
    defer(turn: ExternalTurn, id: string, op: Pending) {
      const calls = pending.get(turn) ?? new Map<string, Pending>();
      if (calls.size >= 32 || calls.has(id)) return false;
      calls.set(id, op);
      pending.set(turn, calls);
      return 'ask' as const;
    },
    claim(turn: ExternalTurn, id: string, op: Pending) {
      const calls = pending.get(turn);
      const prior = calls?.get(id);
      calls?.delete(id);
      return prior?.start === op.start && prior.pid === op.pid && prior.digest === op.digest;
    },
  };
}
