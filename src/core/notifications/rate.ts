/** At most this many notifications a minute; the rest share one summary (L25 §5.9). */
export const PER_MINUTE = 5;
const MINUTE = 60_000;

/**
 * Which notifications get their own window. The items over the limit stay in one group, which the
 * summary counts, until they are read.
 */
export function createRate() {
  let own: number[] = [];
  const grouped = new Set<string>();
  return {
    grouped: grouped as ReadonlySet<string>,
    /** True when `itemId` may show by itself at `now`. */
    take(itemId: string, now: number): boolean {
      own = own.filter((at) => now - at < MINUTE);
      if (own.length < PER_MINUTE) {
        own.push(now);
        return true;
      }
      grouped.add(itemId);
      return false;
    },
    /** Answers whether the group changed. */
    drop: (itemId: string) => grouped.delete(itemId),
  };
}
