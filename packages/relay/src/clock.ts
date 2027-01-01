/** Time comes from here, so that a test can move it. The relay shares no code with Koda (R4466). */
export interface Clock {
  now(): number;
  /** Runs `fn` once after `ms`. The result cancels it. */
  setTimer(ms: number, fn: () => void): () => void;
}

export const systemClock: Clock = {
  // eslint-disable-next-line no-restricted-syntax -- this is the injected clock itself
  now: () => Date.now(),
  setTimer(ms, fn) {
    const handle = setTimeout(fn, ms);
    return () => clearTimeout(handle);
  },
};
