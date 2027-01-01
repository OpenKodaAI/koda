import type { InputBackend } from '@koda/contracts/computer-driver';
import type { DesktopSupport } from '@koda/contracts/views';
import type { Clock } from '../../kernel';
import type { DesktopHost } from '../ports';

/** Between two questions without an answer. It doubles from the first to the last. */
export const FIRST_RETRY_MS = 5_000;
export const LAST_RETRY_MS = 10 * 60_000;

/** `unknown`: nobody answered yet, or not this time. It is never read as "no portal". */
type Portal = 'portal' | 'none' | 'unknown';

/** Which way into a Wayland desktop there is. */
export interface WaylandChoice {
  support(): DesktopSupport;
  backend(): InputBackend;
  /** The last question had an answer. */
  known(): boolean;
  /** Asks the desktop now. Two questions at once are one. */
  refresh(): Promise<void>;
  /** Asks now, and again by itself while there is no portal or no answer. */
  watch(): Promise<void>;
  /** The driver went, perhaps with the portal. Asks again when main has ended it. */
  driverLost(): void;
  /** Asks no more by itself. */
  stop(): void;
}

/**
 * The portal, or `uinput` when there is no portal and the person chose it (L23 §5.4). Nothing takes
 * the place of the portal by itself: `uinput` reaches every program, and the X server beside a
 * compositor reaches a few. So `uinput` needs the word of the desktop that it has no portal (R5203).
 */
export function createWaylandChoice(deps: {
  clock: Clock;
  host: DesktopHost;
  uinputOptIn(): Promise<boolean>;
  /** The answer is another one than before. */
  changed(): void;
}): WaylandChoice {
  let portal: Portal = 'unknown';
  let uinput = false;
  let asking: Promise<void> | undefined;
  let watching = false;
  let silent = 0;
  let cancel: () => void = () => undefined;

  async function look(): Promise<Portal> {
    try {
      // On Wayland the driver answers whether the portal gives the pointer and the keyboard.
      const { ok, reason } = await deps.host.call('computer.selfTest', { kind: 'input' });
      if (ok) return 'portal';
      return reason === 'input_dropped' ? 'none' : 'unknown';
    } catch {
      return 'unknown';
    }
  }

  async function ask(): Promise<void> {
    cancel();
    const before = `${portal} ${uinput}`;
    try {
      uinput = await deps.uinputOptIn();
      portal = await look();
    } finally {
      silent = portal === 'unknown' ? silent + 1 : 0;
      again();
    }
    if (`${portal} ${uinput}` !== before) deps.changed();
  }

  /** A desktop that starts has no portal for some seconds. One can also be installed later. */
  function again() {
    cancel();
    if (!watching || portal === 'portal') return;
    const wait =
      portal === 'none'
        ? LAST_RETRY_MS
        : Math.min(LAST_RETRY_MS, FIRST_RETRY_MS * 2 ** (silent - 1));
    later(wait);
  }

  function later(ms: number) {
    cancel = deps.clock.setTimer(ms, () => void refresh().catch(() => undefined));
  }

  function refresh() {
    asking ??= ask().finally(() => (asking = undefined));
    return asking;
  }

  return {
    support: () => (portal === 'none' ? 'wayland-no-portal' : 'wayland-portal'),
    backend: () => (portal === 'none' && uinput ? 'uinput' : 'wayland-portal'),
    known: () => portal !== 'unknown',
    refresh,
    watch() {
      watching = true;
      silent = 0;
      return refresh();
    },
    driverLost() {
      cancel();
      if (watching) later(FIRST_RETRY_MS);
    },
    stop() {
      watching = false;
      cancel();
    },
  };
}
