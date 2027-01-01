import type { Clock } from './clock';
import { createRate } from './limits';
import type { Pipe } from './pipe';
import { RELAY_LIMITS } from './protocol';

/**
 * What one device sends, in its order and not faster than the limits allow (L24 §5.8). A device over
 * a limit is not closed: its socket is not read for a moment, and the network slows it down.
 */

/** What a stranger may send before the Core knows it. The rest waits in its socket, unread. */
export const STRANGER_BYTES = 262_144;

export interface Reader {
  add(message: Uint8Array): void;
  /** Goes on when something that stopped it is over. */
  drain(): void;
  stop(): void;
}

export function createReader(
  clock: Clock,
  device: Pick<Pipe, 'pause' | 'resume'>,
  deps: {
    known(): boolean;
    /** The Core does not read fast enough. */
    congested(): boolean;
    forward(message: Uint8Array): void;
  },
): Reader {
  const rate = createRate(clock, RELAY_LIMITS.framesPerSecond);
  /** What the socket had already read when it was told to stop. */
  const held: Uint8Array[] = [];
  let bytes = 0;
  let cancel: (() => void) | undefined;
  let paused = false;
  let ended = false;

  function mayGo(next: Uint8Array): boolean {
    if (deps.congested()) return false;
    if (!deps.known() && bytes + next.length > STRANGER_BYTES) return false;
    const wait = rate.wait();
    if (wait > 0) cancel = clock.setTimer(wait, drain);
    return wait === 0;
  }
  function drain(): void {
    cancel?.();
    cancel = undefined;
    for (let next = held[0]; next && !ended; next = held[0]) {
      if (!mayGo(next)) {
        if (!paused) device.pause();
        paused = true;
        return;
      }
      held.shift();
      rate.take();
      bytes += next.length;
      deps.forward(next);
    }
    if (paused && !ended) device.resume();
    paused = false;
  }
  return {
    drain,
    add(message) {
      held.push(message);
      if (!paused) drain();
    },
    stop() {
      ended = true;
      held.length = 0;
      cancel?.();
    },
  };
}
