/**
 * The line a screen reader hears about a pending request (L06 §5.11.1): that an answer is held (and
 * can be undone), and how close an approval is to expiring — only at the thresholds, so a live
 * region does not read out every tick of the countdown. `undefined` says nothing.
 */
export type PendingAnnouncement = 'held' | 'expired' | 'expiresMinute' | 'expiresSoon';

export function pendingAnnouncement(state: {
  held: boolean;
  secondsLeft: number | null;
}): PendingAnnouncement | undefined {
  if (state.held) return 'held';
  const left = state.secondsLeft;
  if (left === null) return undefined;
  if (left <= 0) return 'expired';
  if (left <= 60) return 'expiresMinute';
  if (left <= 5 * 60) return 'expiresSoon';
  return undefined;
}
