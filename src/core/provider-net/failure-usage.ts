import type { UsageCounts, UsageStatus } from '@koda/contracts/entities/usage';
import type { Logger } from '../kernel';

/**
 * The usage a failed or aborted call writes to the ledger (L21 §5.8, adv-m3 renderer #2). One rule
 * for the streamed step and the one-shot:
 *
 * - the vendor reported usage (`finish-step` arrived before the cut): that usage, not an estimate;
 * - `error` before the vendor sent any part of a response (a 429, 401, 5xx, a refused connection):
 *   the request was rejected and is billed nothing, so zero counts and no estimate (`{}`);
 * - otherwise (`aborted` at any point, or an `error` after the response began): `null`, so the
 *   ledger estimates the row from the step's assembled request and streamed text, or writes it as
 *   unknown when nothing can count it (a one-shot has no step). Never a computed 0.
 */
export function failureUsage(
  status: Extract<UsageStatus, 'error' | 'aborted'>,
  seen: { usage: UsageCounts | null; responded: boolean },
): UsageCounts | null {
  if (seen.usage !== null) return seen.usage;
  if (status === 'error' && !seen.responded) return {};
  return null;
}

/** A second ledger error cannot replace the model reply, the provider error or its reset time. */
export function recordPreservingOutcome<T>(
  write: () => T,
  logger: Pick<Logger, 'error'> | undefined,
  retry = write,
): T | null {
  try {
    return write();
  } catch {
    logger?.error('usage write failed, retrying once');
    try {
      return retry();
    } catch {
      logger?.error('usage write failed twice');
      return null;
    }
  }
}
