import { BASE_ENV, PLATFORM_ENV } from './child-env';
export const windowsHomeNames: readonly string[] = ['USERPROFILE', 'APPDATA', 'LOCALAPPDATA'];
const runtimeHomeNames = [
  'CLAUDE_CONFIG_DIR',
  'CODEX_HOME',
  'COPILOT_HOME',
  'HOME',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_STATE_HOME',
  'XDG_CACHE_HOME',
  ...windowsHomeNames,
] as const;

/** Names each consumer row of §5.5 may add (the static test of AC 53 checks spawns against it). */
export const CONSUMER_ENV = {
  'agent-shell': [
    'TMPDIR',
    'TMP',
    'TEMP',
    'PWD',
    'TERM',
    'PAGER',
    'GIT_PAGER',
    'GIT_TERMINAL_PROMPT',
    'KODA_AGENT',
    'KODA_RUN',
    'npm_config_cache',
    'PIP_CACHE_DIR',
    'GOMODCACHE',
    'CARGO_HOME',
    'GRADLE_USER_HOME',
    'YARN_CACHE_FOLDER',
    'PNPM_STORE_DIR',
    'MAVEN_OPTS',
  ],
  'user-terminal': ['TERM'],
  'sign-in-terminal': ['TERM', ...runtimeHomeNames],
  git: [
    'GIT_TERMINAL_PROMPT',
    'GIT_CONFIG_NOSYSTEM',
    'GIT_CONFIG_SYSTEM',
    'GIT_CONFIG_GLOBAL',
    'GIT_ALLOW_PROTOCOL',
    'GIT_OPTIONAL_LOCKS',
    'GIT_INDEX_FILE',
    'GIT_LFS_SKIP_SMUDGE',
    'GIT_NO_LAZY_FETCH',
    'GIT_CEILING_DIRECTORIES',
    'GIT_PAGER',
    'GIT_EDITOR',
    'GIT_ASKPASS',
    'SSH_ASKPASS',
    'SSH_ASKPASS_REQUIRE',
    'GIT_PROXY_COMMAND',
    'GIT_SSH_COMMAND',
    'GIT_AUTHOR_NAME',
    'GIT_AUTHOR_EMAIL',
    'GIT_COMMITTER_NAME',
    'GIT_COMMITTER_EMAIL',
    'SSH_AUTH_SOCK',
    'GNUPGHOME',
    'GPG_TTY',
  ],
  'mcp-stdio': ['TMPDIR', 'TMP', 'TEMP', 'UV_PYTHON_INSTALL_DIR', 'UV_CACHE_DIR'],
  'agent-cli': runtimeHomeNames,
  'copilot-rpc': ['COPILOT_CONNECTION_TOKEN'],
  /** `XAUTHORITY`: a window of the browser on Linux has to sign in to the X server (R4499). */
  'browser-driver': ['PLAYWRIGHT_BROWSERS_PATH', 'XAUTHORITY'],
  /** The Mac app is the window and the command line in one. This makes it answer (ADR 0214). */
  'tailscale-cli': ['TERM', 'TAILSCALE_BE_CLI'],
} as const satisfies Record<string, readonly string[]>;

/** Never passed, even when a user or server config names them (§5.5). */
export function isNeverPassed(name: string): boolean {
  if (name === 'KODA_AGENT' || name === 'KODA_RUN') return false;
  return (
    /^KODA_/.test(name) ||
    /^ELECTRON_/.test(name) ||
    /^DYLD_/.test(name) ||
    name === 'NODE_OPTIONS' ||
    name === 'NODE_PATH' ||
    name === 'LD_PRELOAD'
  );
}

/** True when `name` is in a base group or in some consumer row (the AC 53 static test). */
export function isListedEnvName(name: string): boolean {
  if ((BASE_ENV as readonly string[]).includes(name)) return true;
  if (Object.values(PLATFORM_ENV).some((names) => names.includes(name))) return true;
  return Object.values(CONSUMER_ENV).some((names) => (names as readonly string[]).includes(name));
}
