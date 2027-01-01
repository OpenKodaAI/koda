import { posix } from 'node:path';
import { localShell } from './tools';

/** These accept `-ilc` and print a colon-separated `"$PATH"`. Nushell and csh do not. */
const LOGIN_SHELLS = new Set(['bash', 'zsh', 'fish', 'ksh', 'dash', 'sh']);

/**
 * The shell that CLI discovery and the installer terminal use (L05 §5.3). It is the user's own,
 * because its startup files hold the search path that nvm, mise and similar tools set (R4067).
 */
export function loginShell(
  platform: NodeJS.Platform,
  env: Readonly<Record<string, string | undefined>>,
  exists: (path: string) => boolean,
): string {
  const own = env['SHELL'];
  if (
    platform !== 'win32' &&
    own &&
    posix.isAbsolute(own) &&
    LOGIN_SHELLS.has(posix.basename(own)) &&
    exists(own)
  )
    return own;
  return localShell(platform, env, exists).shellPath;
}
