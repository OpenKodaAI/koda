/**
 * The day and the month of the desktop on a host with another time zone (L24b §5.33.7). The desktop
 * says when its periods began, and how far that is from the same border here is the shift.
 */

const DAY = 86_400_000;
/** Some time inside the period that began at `since`, in each of the two zones. */
const INSIDE = { day: DAY / 2, month: DAY } as const;

/** When the period of the desktop that runs now began. `beginsAt`: the same for this host. */
export function periodOf(
  length: keyof typeof INSIDE,
  { since, now, beginsAt }: { since: number; now: number; beginsAt: (at: number) => number },
): number {
  const shift = since - beginsAt(since + INSIDE[length]);
  return Math.max(since, beginsAt(now - shift) + shift);
}
