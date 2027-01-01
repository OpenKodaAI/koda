import type { InboxVariant, NeedsYouReason } from '@koda/contracts/entities/inbox';
import { decisionKey } from '../producers/keys';
import type { ApprovalSnapshot, RunSnapshot } from '../producers/ports';

/**
 * The reason a run is on the needs-you list (L25 §5.13), by priority; `undefined` when it is not.
 * Holds that clear by themselves (`agent-busy`, `task-limit`, `usage-limit` with a known
 * `hold_until`, …) are not needs-you.
 */

const HOLD_REASONS: Partial<Record<string, NeedsYouReason>> = {
  'approval-expired': 'expired',
  budget: 'budget',
  credentials: 'credentials',
  'runtime-unavailable': 'runtime',
  storage: 'storage',
};

const ENDED = new Set(['completed', 'failed', 'cancelled']);

export interface RunReason {
  reason: NeedsYouReason;
  /** The approval of reason `approval`. */
  approval?: ApprovalSnapshot;
}

export function waitsForApproval(run: RunSnapshot) {
  return (
    run.status === 'waiting_approval' ||
    (run.status === 'paused' && run.resumeTo === 'waiting_approval')
  );
}

/** The variant of the item that tells about the state of the run now, if one does (L25 §5.2). */
export function failureOf(run: RunSnapshot): InboxVariant | null {
  if (run.status === 'interrupted') return 'interrupted';
  if (run.status !== 'held') return null;
  return run.holdReason === 'approval-expired' ? 'approval-expired' : 'held';
}

export function runReason(
  run: RunSnapshot,
  blocking: readonly ApprovalSnapshot[],
  options: { skipInterrupted?: boolean } = {},
): RunReason | undefined {
  const first = blocking[0];
  if (waitsForApproval(run) && first) return { reason: 'approval', approval: first };
  if (run.status === 'waiting_input') return { reason: 'input' };
  if (run.hasUnknownStep && !ENDED.has(run.status)) return { reason: 'unknown' };
  if (run.status === 'interrupted') {
    return options.skipInterrupted ? undefined : { reason: 'interrupted' };
  }
  if (run.status !== 'held' || run.holdReason === null) return undefined;
  if (run.holdReason === 'usage-limit') {
    return run.holdUntil === null ? { reason: 'usage' } : undefined;
  }
  const reason = HOLD_REASONS[run.holdReason];
  return reason ? { reason } : undefined;
}

/** The message key of a run row (the inbox item's `title_key`, §5.2) and its params. */
export function runTitle(
  run: RunSnapshot,
  found: RunReason,
  agent: string,
): { key: string; params: Record<string, string | number> } {
  switch (found.reason) {
    case 'approval':
      return {
        key: decisionKey(found.approval ?? { kind: 'tool' }),
        params: { agent, title: found.approval?.title ?? '' },
      };
    case 'input':
      return { key: run.takeover?.reasonKey ?? 'inbox.form', params: { agent } };
    case 'expired':
      return { key: 'inbox.approval_expired', params: { agent } };
    case 'interrupted':
      return { key: 'inbox.run_interrupted', params: { agent } };
    case 'unknown':
      return { key: 'inbox.run_unknown', params: { agent } };
    default:
      return { key: `inbox.run_held.${run.holdReason ?? 'budget'}`, params: { agent } };
  }
}
