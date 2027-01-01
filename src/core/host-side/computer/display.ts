import type { Clock } from '../../kernel';

/**
 * The session of the user at the screen of this host (L23 §5.11). A Core that began over SSH has no
 * display of its own, so it reads what the programs of its own user were started with. No program of
 * another user is read, because their screen is not ours.
 */

export interface UserScreen {
  /** The one that has a driver of Koda is `x11`. */
  kind: 'x11' | 'wayland';
  /** `:0`. Under Wayland the one of its X server, when there is one. */
  display: string | null;
  /** Where the sign-in to the X server is. */
  xAuthority: string | null;
}

export type Environment = Readonly<Record<string, string | undefined>>;

/** A display of this computer. `localhost:10.0` is the screen of whoever came over SSH. */
const HERE = /^:\d{1,5}(?:\.\d{1,3})?$/;
/** A session does not end or begin between two calls of one run. */
const KNOWN_MS = 15_000;

function screenOf(env: Environment): UserScreen | null {
  // A program that root started from the session of somebody else.
  if (env['SUDO_UID'] !== undefined) return null;
  const shown = env['DISPLAY'] ?? '';
  const display = HERE.test(shown) ? shown : null;
  const wayland = !!env['WAYLAND_DISPLAY'] || env['XDG_SESSION_TYPE'] === 'wayland';
  if (!wayland && display === null) return null;
  const file = env['XAUTHORITY'];
  const xAuthority = file?.startsWith('/') ? file : null;
  return { kind: wayland ? 'wayland' : 'x11', display, xAuthority };
}

/** A Wayland session has an X server too, so one program that says Wayland decides. */
export function screenOfUser(environments: Iterable<Environment>): UserScreen | null {
  let found: UserScreen | null = null;
  for (const env of environments) {
    const screen = screenOf(env);
    if (screen?.kind === 'wayland') return screen;
    // The sign-in is not in the environment of every program.
    if (screen && (!found || (!found.xAuthority && screen.xAuthority))) found = screen;
  }
  return found;
}

/** `environments`: of the programs of this user. It is asked at most every few seconds. */
export function createDisplayLook(deps: {
  clock: Pick<Clock, 'now'>;
  environments(): Iterable<Environment>;
}): () => UserScreen | null {
  let known: { at: number; screen: UserScreen | null } | undefined;
  return () => {
    const now = deps.clock.now();
    if (known && now - known.at < KNOWN_MS && now >= known.at) return known.screen;
    known = { at: now, screen: screenOfUser(deps.environments()) };
    return known.screen;
  };
}
