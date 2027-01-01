import { INJECTION_WINDOW_MS } from '@koda/contracts/computer-driver';

/** Times of the button events kept. A click is asked about within seconds. */
const MAX_TIMES = 1_024;

/** The clock of the day, which the time service or the person can set, and one that nobody sets. */
export interface JournalClock {
  now(): number;
  monotonic(): number;
}

interface Moment {
  wall: number;
  mono: number;
}
interface Span {
  from: Moment;
  /** Null: the system did not take the event yet. */
  to: Moment | null;
}

/**
 * When the driver injected an event (L23 §5.7). It holds times and nothing else: no key, no text
 * and no place.
 */
export class Journal {
  private buttons: Span[] = [];
  private last: number | null = null;

  constructor(private readonly clock: JournalClock) {}

  private moment(): Moment {
    return { wall: this.clock.now(), mono: this.clock.monotonic() };
  }

  record(kind: 'button' | 'other'): void {
    const at = this.moment();
    this.last = at.mono;
    if (kind === 'button') this.keep({ from: at, to: at });
  }

  /**
   * Events that the system takes some time after they were sent. Until the answer they count as
   * happening, because nobody knows when the click arrives (R5212).
   */
  sent(kind: 'button' | 'other'): () => void {
    const span: Span = { from: this.moment(), to: null };
    if (kind === 'button') this.keep(span);
    return () => {
      span.to = this.moment();
      this.last = span.to.mono;
    };
  }

  private keep(span: Span): void {
    this.buttons.push(span);
    if (this.buttons.length > MAX_TIMES) this.buttons.shift();
  }

  /** As a time of the day, counted back from now. */
  get lastInjectedAt(): number | null {
    return this.last === null ? null : this.clock.now() - (this.clock.monotonic() - this.last);
  }

  /**
   * A button event within the window around `at`, a time of the day. The clock can be set before or
   * after the page told it, so a match on one of the two clocks is enough (R5204).
   */
  injectedAt(at: number): boolean {
    const mono = this.clock.monotonic() - (this.clock.now() - at);
    const within = (time: number, from: number, to = Infinity) =>
      time >= from - INJECTION_WINDOW_MS && time <= to + INJECTION_WINDOW_MS;
    return this.buttons.some(
      ({ from, to }) => within(at, from.wall, to?.wall) || within(mono, from.mono, to?.mono),
    );
  }
}
