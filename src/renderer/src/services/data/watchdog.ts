import type { Timers } from '../transport/types';

/**
 * Finds a stream that died without a word: `dead` runs when no frame came for `afterMs` (L30 §5.7).
 * A frame only notes the time, so a busy stream does not set a timer for each of them. A hidden page
 * has none at all (L27 B12), and looks as soon as it is visible again.
 */
export class Watchdog {
  private timer: unknown;
  private seenAt = 0;
  private armed = false;

  constructor(
    private readonly timers: Timers,
    private readonly afterMs: number,
    private readonly dead: () => void,
  ) {}

  /** A frame came, or the stream was opened. */
  seen(): void {
    this.seenAt = this.timers.now();
    if (this.armed) return;
    this.armed = true;
    document.addEventListener('visibilitychange', this.look);
    this.look();
  }

  stop(): void {
    this.armed = false;
    document.removeEventListener('visibilitychange', this.look);
    this.rest();
  }

  private rest(): void {
    if (this.timer !== undefined) this.timers.clearTimeout(this.timer);
    this.timer = undefined;
  }

  private readonly look = (): void => {
    this.rest();
    if (document.hidden) return;
    const left = this.seenAt + this.afterMs - this.timers.now();
    if (left > 0) this.timer = this.timers.setTimeout(this.look, left);
    else {
      this.stop();
      this.dead();
    }
  };
}
