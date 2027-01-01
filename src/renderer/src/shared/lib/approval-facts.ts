import { clampHeldAnswer } from './deferred-answers';

/**
 * What the screens know of an approval at the moment someone answers it: when it expires and
 * which options it offers. Screens that read an approval (the pending card, the inbox) remember
 * it here, so an answer made anywhere (the transcript block, a key, the inbox) is held for no
 * longer than the approval lives (`undoWindow`) and maps to an option it offers (L09 §5.8).
 * Memory only; the newest few hundred are kept.
 */

export interface ApprovalFacts {
  expiresAt: string | null;
  options: readonly string[];
}

const MAX_FACTS = 200;
const facts = new Map<string, ApprovalFacts>();

/** Remembers the approvals just read (a later read of the same id replaces the earlier one). */
export function rememberApprovals(
  items: readonly { id: string; expiresAt: string | null; options: readonly string[] }[],
): void {
  for (const { id, expiresAt, options } of items) {
    facts.delete(id);
    facts.set(id, { expiresAt, options });
    clampHeldAnswer(id, expiresAt);
  }
  for (const id of facts.keys()) {
    if (facts.size <= MAX_FACTS) break;
    facts.delete(id);
  }
}

export function approvalFacts(id: string): ApprovalFacts | undefined {
  return facts.get(id);
}

/** Test hook. */
export function resetApprovalFacts(): void {
  facts.clear();
}
