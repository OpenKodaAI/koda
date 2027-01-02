import type { Presence } from '@koda/contracts/entities/inbox';
import { KodaError, type Clock } from '../kernel';

/** Who reports the windows of this process's own desktop. No client id looks like it. */
export const MAIN_CLIENT = 'main:';

interface Entry extends Presence {
  clientId: string;
}

export interface PresenceBook {
  /** A window belongs to the client that named it first (R4102): another one is `rpc.forbidden`. */
  report(clientId: string, presence: Presence): void;
  /** A client is gone, and its windows with it. */
  release(clientId: string): void;
  /** A focused window was used within `idleSeconds` (L25 §5.10). */
  active(idleSeconds: number): boolean;
  /** What the focused windows show, as one value to compare. */
  screen(): string;
  /** A focused window shows what `href` opens. */
  visible(href: string): boolean;
}

/** The anchor inside a conversation: the conversation is on screen without it. */
const ANCHOR = 'message';

function shows(route: string, href: string): boolean {
  const shown = new URL(route, 'app://koda');
  const target = new URL(href, 'app://koda');
  if (shown.pathname !== target.pathname) return false;
  return [...target.searchParams].every(
    ([name, value]) => name === ANCHOR || shown.searchParams.get(name) === value,
  );
}

export function createPresence(clock: Clock): PresenceBook {
  const windows = new Map<string, Entry>();
  const focused = () => [...windows.values()].filter((entry) => entry.focused);
  return {
    report(clientId, presence) {
      const owner = windows.get(presence.windowId)?.clientId;
      if (owner !== undefined && owner !== clientId) throw new KodaError('rpc.forbidden');
      windows.set(presence.windowId, { ...presence, clientId });
    },
    release(clientId) {
      for (const [id, entry] of windows) if (entry.clientId === clientId) windows.delete(id);
    },
    active: (idleSeconds) =>
      focused().some((e) => clock.now() - Date.parse(e.lastInputAt) < idleSeconds * 1_000),
    screen: () =>
      focused()
        .map((entry) => entry.visibleRoute ?? '')
        .sort()
        .join('\n'),
    visible: (href) =>
      focused().some(
        (entry) => entry.visibleRoute?.startsWith('/') && shows(entry.visibleRoute, href),
      ),
  };
}
