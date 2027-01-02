import type { CancelTimer, Clock, KodaError } from '../kernel';
import { problemOf, type TailscaleProblem } from './tailscale-cli';

/**
 * The person helps themselves outside of Koda: installs Tailscale, signs in, turns certificates on. So
 * Koda looks again on its own, and nobody has to come back and press a button (R5904).
 */

const SOON_MS = 5_000;
/** Ten minutes of them. Then the person went away, and each look starts a program. */
const SOON_LOOKS = 120;
const LATER_MS = 60_000;

/** What a look without a change finds. The others show only when Koda tries the whole way. */
const SEEN = new Set<TailscaleProblem>([
  'missing',
  'not_running',
  'stopped',
  'starting',
  'signed_out',
  'needs_approval',
  'outdated',
  'https_disabled',
  'no_answer',
]);

/** Whether the switch stays on although nothing listens: the rest happens in Tailscale. */
export const waitsForPerson = (error: KodaError): boolean => problemOf(error) !== undefined;

export function createTailscaleWait(clock: Clock) {
  let cancel: CancelTimer | undefined;
  let looks = 0;
  function stop(): void {
    cancel?.();
    cancel = undefined;
  }
  return {
    stop,
    /** Somebody asked for it again, so the next minutes count. */
    fresh(): void {
      stop();
      looks = 0;
    },
    /** Plans the next look. Nothing for an address that somebody opened to the internet on purpose. */
    after(error: KodaError, look: () => void): void {
      stop();
      const why = problemOf(error);
      if (why === undefined || why === 'funnel') return;
      looks += 1;
      const soon = SEEN.has(why) && looks <= SOON_LOOKS;
      cancel = clock.setTimer(soon ? SOON_MS : LATER_MS, look);
    },
  };
}
