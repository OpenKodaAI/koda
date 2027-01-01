/** The part of a DOM event that says whether a person clicked. */
export interface PointerPress {
  isTrusted: boolean;
  detail: number;
  timeStamp: number;
}

export interface Clocks {
  epoch: number;
  monotonic: number;
}

const clocks = (): Clocks => ({ epoch: Date.now(), monotonic: performance.now() });

/**
 * When a person clicked, in the clock of the Core, or undefined for a press that no pointer made
 * (L23 §5.7). `detail` is 0 for a key and for a click that a script made.
 *
 * The time of the event is counted back from now. `performance.timeOrigin` would be off by the
 * hours that the computer slept, and then a click of the agent would not be recognised (R4605).
 */
export function clickTime(press: PointerPress, now: Clocks = clocks()): number | undefined {
  if (!press.isTrusted || press.detail < 1) return undefined;
  return Math.round(now.epoch - (now.monotonic - press.timeStamp));
}
