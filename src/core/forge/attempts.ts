import type { Clock } from '../kernel';
import { stamp } from './protocol';

/** How far apart the two clocks can be when no response has stated the provider's time. */
const doubtMs = 600000;
const httpDate = /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/;

/** Provider time minus local time, from the `Date` header of the latest response (R4070). */
export class ProviderClock {
  offset: number | undefined;
  constructor(private readonly clock: Clock) {}
  observe(date: string | null) {
    const at = date && httpDate.test(date) ? Date.parse(date) : NaN;
    if (Number.isFinite(at)) this.offset = at - this.clock.now();
  }
}
/** A lost write, placed on the provider's clock. Compare entries only through these methods. */
export interface Attempt {
  /** True when an equal entry is not older than the attempt, so it can be its effect. */
  includes(created: unknown): boolean;
  /** True when a list that starts with the newest entry must be read past this one. */
  reaches(created: unknown): boolean;
  /** True when an equal entry was only slightly older and nobody knows the provider's time. */
  ambiguous(): boolean;
}
export function attempt(
  sent: { at: number; offset: number | undefined }[],
  time: ProviderClock,
): Attempt {
  // Often the read itself brings the first `Date`, so look at the clock for each comparison.
  const start = () => {
    const offsets = sent.map((write) => write.offset ?? time.offset);
    const from = Math.min(...sent.map((write, i) => write.at + (offsets[i] ?? 0)));
    // Provider timestamps can have a precision of one second.
    return { from: Math.floor(from / 1000) * 1000, known: !offsets.includes(undefined) };
  };
  const reaches = (created: unknown) => {
    const { from, known } = start();
    return Date.parse(stamp(created)) >= from - (known ? 0 : doubtMs);
  };
  let near = false;
  return {
    reaches,
    includes(created) {
      if (Date.parse(stamp(created)) >= start().from) return true;
      near ||= reaches(created);
      return false;
    },
    ambiguous: () => near,
  };
}
