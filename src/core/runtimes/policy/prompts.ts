import type { ExternalKind, ExternalStart, ExternalTurn } from '../ports';

/** Retry compares operation inputs. Protocol correlation fields change on every dispatch. */
export function operationInput(kind: ExternalKind, input: Record<string, unknown>) {
  if (kind === 'codex') {
    const {
      turnId: _turn,
      threadId: _thread,
      itemId: _item,
      approvalId: _approval,
      startedAtMs: _started,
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

const PENDING = 256;

/** Only the matching permission-prompt call may continue a deferred PreToolUse review. */
export function permissionPrompts() {
  const pending = new WeakMap<ExternalTurn, Map<string, Pending>>();
  return {
    defer(turn: ExternalTurn, id: string, op: Pending) {
      const calls = pending.get(turn) ?? new Map<string, Pending>();
      // A CLI can end a call after its hook and before its prompt. Such an entry gives way.
      const [oldest] = calls.keys();
      if (calls.size >= PENDING && oldest !== undefined) calls.delete(oldest);
      calls.delete(id);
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
