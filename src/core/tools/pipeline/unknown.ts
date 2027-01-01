import type { ApprovalAnswer } from '@koda/contracts/entities/approval';
import type { ToolClass, UnknownSet } from '@koda/contracts/entities/tool';

/**
 * The three sets of L08 §4.1 (R52), defined only here. A call in any set gets `unknown_class = 1`
 * and a durable `tool.started`. Home-effect calls exist only in host runs (L24b, M10).
 */

const REMOTE_EFFECT: readonly ToolClass[] = ['send', 'spend', 'publish', 'delete'];

export function unknownSetOf(
  classes: readonly ToolClass[],
  executor: { processSet: boolean; remoteEffect?: boolean; homeCall?: boolean },
): UnknownSet | null {
  if (executor.remoteEffect || classes.some((c) => REMOTE_EFFECT.includes(c)))
    return 'remote-effect';
  if (executor.processSet) return 'process';
  if (executor.homeCall) return 'home-effect';
  return null;
}

/** The `outcome_unknown` options: `run_again` only for calls Koda executed (L08 §4.1, AC 21). */
export function outcomeUnknownOptions(executor: 'koda' | 'runtime'): ApprovalAnswer[] {
  return executor === 'koda' ? ['happened', 'run_again', 'skip'] : ['happened', 'skip'];
}

/** Fixed English notices the model receives (never shown to people, L08 §5.3). */
export function terminatedNotice(seconds: number): string {
  return `[terminated by Koda after ${seconds} s; it may have partly run; re-check state before retrying]`;
}

export const REMOTE_NOTICE =
  '[the request may still be running remotely; re-check before retrying]';
