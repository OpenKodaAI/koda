import type { Box } from './own-windows';

/** One small window over the desktop: the sign or the approval panel (L23 §5.7). */
export interface Surface {
  /** The page and its preload are there. */
  readonly ready: Promise<void>;
  send(channel: string, payload: unknown): void;
  /** What the preload says. The payload is not checked yet. */
  on(channel: string, listener: (payload: unknown) => void): void;
  place(box: Box): void;
  /** Without the focus. */
  show(): void;
  /** Clicks pass through to the window below. */
  passClicks(pass: boolean): void;
  /** The window or its process ended and `close` was not called. */
  onGone(listener: () => void): void;
  close(): void;
}

/**
 * Channel names of the two preloads. `src/preload/computer-*.ts` cannot import main, so it repeats
 * them; the Electron test uses both sides.
 */
export const SIGN_CHANNELS = {
  text: 'koda:sign-text',
  drawn: 'koda:sign-drawn',
  over: 'koda:sign-over',
  stop: 'koda:sign-stop',
} as const;
export const PANEL_CHANNELS = {
  approvals: 'koda:panel-approvals',
  height: 'koda:panel-height',
} as const;
/** Answered with the words for a list of keys. */
export const PANEL_WORDS_CHANNEL = 'koda:panel-words';
