import type { UsageWindow } from '@/domain';

/** A usage window whose numbers a source reported (L04 §9.1 item 5). */
export type KnownUsageWindow = UsageWindow & { used: number; resetsInSeconds: number };

/**
 * The windows that can be drawn as meters. A window with an unknown `used` or reset time is left
 * out: unknown is never shown as 0% (L04 §5.11). The Usage card's "unknown" texts are L04 §9 item 8.
 */
export function knownWindows(windows: readonly UsageWindow[]): KnownUsageWindow[] {
  return windows.filter(
    (window): window is KnownUsageWindow => window.used !== null && window.resetsInSeconds !== null,
  );
}
