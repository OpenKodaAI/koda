/**
 * Where the vendors' installers and the package managers put a program (L05 §5.4, R5913). An app
 * that is started from the Dock or the Start menu has a short search path, so these are searched
 * too, on this computer and on a host.
 */

/** Under the home folder. */
export const HOME_PLACES = [
  '.local/bin',
  '.claude/local',
  '.npm-global/bin',
  '.bun/bin',
  '.local/share/pnpm',
  'Library/pnpm',
  '.yarn/bin',
  '.grok/bin',
  '.kimi-code/bin',
  '.minimax-code/bin',
  '.opencode/bin',
] as const;

/** Homebrew on both kinds of Mac and on Linux, and what administrators install. */
export const UNIX_PLACES = [
  '/opt/homebrew/bin',
  '/usr/local/bin',
  '/home/linuxbrew/.linuxbrew/bin',
] as const;

/** The variable of Windows and the folder under it. */
export const WINDOWS_PLACES = [
  ['APPDATA', 'npm'],
  ['LOCALAPPDATA', 'Programs'],
  ['LOCALAPPDATA', 'Programs\\OpenAI\\Codex\\bin'],
  ['LOCALAPPDATA', 'agy\\bin'],
  ['LOCALAPPDATA', 'Microsoft\\WinGet\\Links'],
  ['LOCALAPPDATA', 'pnpm'],
  ['USERPROFILE', 'scoop\\shims'],
] as const;
