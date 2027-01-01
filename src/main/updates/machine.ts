import type { KodaErrorCode } from '@koda/contracts/errors';
import type { FeedFile } from './feed';

/** The state machine of L29 §4.1, without a clock, a network or a disk. */

export interface Offer {
  version: string;
  file: FeedFile;
}
interface Ready {
  at: 'ready';
  offer: Offer;
}
export type Phase =
  | { at: 'idle' }
  /** `kept`: something is ready to install, and stays so unless a newer version exists. */
  | { at: 'checking'; kept?: Ready }
  | { at: 'up-to-date'; checkedAt: number }
  | { at: 'available'; offer: Offer }
  | { at: 'downloading'; offer: Offer; pct: number }
  | Ready
  | { at: 'error'; code: KodaErrorCode }
  | { at: 'off' };

export type UpdateEvent =
  | { type: 'check' }
  /** Nothing newer, not for this installation yet, or no feed at all. */
  | { type: 'none'; now: number }
  /** `download`: install mode with "Install updates automatically". */
  | { type: 'found'; offer: Offer; download: boolean }
  | { type: 'download' }
  | { type: 'progress'; pct: number }
  | { type: 'downloaded' }
  | { type: 'failed'; code: KodaErrorCode }
  /** A quit, or another channel: what was offered counts no more. */
  | { type: 'reset' };

/** The same object when the event means nothing in this state. */
export function next(phase: Phase, event: UpdateEvent): Phase {
  switch (event.type) {
    case 'check':
      if (phase.at === 'off' || phase.at === 'checking' || phase.at === 'downloading') return phase;
      return phase.at === 'ready' ? { at: 'checking', kept: phase } : { at: 'checking' };
    case 'none':
      if (phase.at !== 'checking') return phase;
      return phase.kept ?? { at: 'up-to-date', checkedAt: event.now };
    case 'found': {
      if (phase.at !== 'checking') return phase;
      const { offer } = event;
      if (phase.kept?.offer.version === offer.version) return phase.kept;
      return event.download ? { at: 'downloading', offer, pct: 0 } : { at: 'available', offer };
    }
    case 'download':
      return phase.at === 'available' ? { at: 'downloading', offer: phase.offer, pct: 0 } : phase;
    case 'progress': {
      if (phase.at !== 'downloading') return phase;
      const pct = Math.min(100, Math.max(phase.pct, Math.floor(event.pct)));
      return pct === phase.pct ? phase : { ...phase, pct };
    }
    case 'downloaded':
      return phase.at === 'downloading' ? { at: 'ready', offer: phase.offer } : phase;
    case 'failed':
      if (phase.at === 'off') return phase;
      // A check that fails says nothing about the version that is ready.
      if (phase.at === 'checking' && phase.kept) return phase.kept;
      return { at: 'error', code: event.code };
    case 'reset':
      return phase.at === 'off' ? phase : { at: 'idle' };
  }
}
