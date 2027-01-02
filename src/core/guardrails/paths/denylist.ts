/**
 * The built-in denylist of L09 §5.9 (read and write, every mode, every tool, the sandbox profile).
 * Entries are home-relative or absolute; `builtInDenylist` expands them for one platform. The user
 * adds entries through `guardrails.denylistExtra` and cannot remove these.
 */

export type DenyPlatform = 'darwin' | 'linux' | 'win32';

const CREDENTIALS = [
  '.ssh',
  '.gnupg',
  '.aws',
  '.azure',
  '.config/gcloud',
  '.kube',
  '.docker/config.json',
  '.netrc',
  '.npmrc',
  '.pypirc',
  '.git-credentials',
  '.config/git/credentials',
  '.config/gh',
  '.config/glab-cli',
  '.config/op',
  '.password-store',
  '.cargo/credentials',
  '.cargo/credentials.toml',
  '.terraform.d',
  '.terraformrc',
  '.vault-token',
  '.local/share/keyrings',
  '.config/1Password',
  '.config/Bitwarden',
];

const AGENT_CLIS = [
  '.claude',
  '.claude.json',
  '.codex',
  '.copilot',
  '.config/github-copilot',
  '.gemini',
  '.grok',
  '.vibe',
  '.qwen',
  '.kimi-code',
  '.minimax',
  '.minimax-code',
  '.config/opencode',
  '.local/share/opencode',
];

const HISTORIES = [
  '.bash_history',
  '.zsh_history',
  '.local/share/fish/fish_history',
  '.python_history',
  '.node_repl_history',
  '.psql_history',
  '.mysql_history',
  '.sqlite_history',
  '.local/share/powershell/PSReadLine',
];

const KODA_HOME = ['.koda'];

const LINUX_BROWSERS = [
  '.config/google-chrome',
  '.config/chromium',
  '.config/microsoft-edge',
  '.config/BraveSoftware',
  '.mozilla/firefox',
];

const DARWIN = [
  'Library/Keychains',
  'Library/Application Support/Google/Chrome',
  'Library/Application Support/Chromium',
  'Library/Application Support/Microsoft Edge',
  'Library/Application Support/BraveSoftware',
  'Library/Application Support/Firefox',
  'Library/Safari',
  'Library/Group Containers/2BUA8C4S2C.com.1password',
  'Library/Application Support/Bitwarden',
  'Library/Application Support/Koda',
  'Library/Application Support/Koda Dev',
  'Library/Application Support/koda-core',
];

const WIN32 = [
  'AppData/Roaming/Microsoft/Credentials',
  'AppData/Roaming/Microsoft/Protect',
  'AppData/Local/Microsoft/Vault',
  'AppData/Roaming/Microsoft/Windows/PowerShell/PSReadLine',
  'AppData/Local/Google/Chrome/User Data',
  'AppData/Local/Chromium/User Data',
  'AppData/Local/Microsoft/Edge/User Data',
  'AppData/Local/BraveSoftware',
  'AppData/Roaming/Mozilla/Firefox',
  'AppData/Local/1Password',
  'AppData/Roaming/Bitwarden',
  'AppData/Roaming/Koda',
  'AppData/Roaming/Koda Dev',
  'AppData/Roaming/koda-core',
];

const LINUX_DATA = ['.config/Koda', '.config/Koda Dev', '.config/koda-core'];

/** Browser and password-manager profiles of snap and flatpak installs (adv-m3 guardrails #25). */
const LINUX_SANDBOXED_APPS = [
  'snap/chromium',
  'snap/firefox',
  'snap/brave',
  'snap/bitwarden',
  '.var/app/com.google.Chrome',
  '.var/app/org.chromium.Chromium',
  '.var/app/com.microsoft.Edge',
  '.var/app/com.brave.Browser',
  '.var/app/org.mozilla.firefox',
  '.var/app/com.bitwarden.desktop',
  '.var/app/com.onepassword.OnePassword',
];

/**
 * Where the platform's configuration roots really are: `XDG_CONFIG_HOME` / `XDG_DATA_HOME` on
 * Linux and macOS, a redirected `%APPDATA%` / `%LOCALAPPDATA%` on Windows. Each entry under the
 * default root is also denied under the redirected one (adv-m3 guardrails #25).
 */
export interface DenyEnv {
  XDG_CONFIG_HOME?: string | undefined;
  XDG_DATA_HOME?: string | undefined;
  APPDATA?: string | undefined;
  LOCALAPPDATA?: string | undefined;
}

const REDIRECTS: readonly [keyof DenyEnv, string][] = [
  ['XDG_CONFIG_HOME', '.config/'],
  ['XDG_DATA_HOME', '.local/share/'],
  ['APPDATA', 'AppData/Roaming/'],
  ['LOCALAPPDATA', 'AppData/Local/'],
];

const isAbsolute = (path: string) => path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path);

function redirected(entries: readonly string[], env: DenyEnv): string[] {
  const out: string[] = [];
  for (const [name, prefix] of REDIRECTS) {
    const root = env[name]?.replace(/\\/g, '/').replace(/\/+$/, '');
    if (!root || !isAbsolute(root)) continue;
    for (const entry of entries) {
      if (entry.startsWith(prefix)) out.push(`${root}/${entry.slice(prefix.length)}`);
    }
  }
  return out;
}

const ABSOLUTE_POSIX = ['/etc/shadow', '/etc/sudoers'];

/** Absolute (not yet realpathed) entries for a platform, plus Koda's own data directory. */
export function builtInDenylist(
  home: string,
  platform: DenyPlatform,
  dataDir: string,
  env: DenyEnv = {},
): string[] {
  const base = home.replace(/\\/g, '/').replace(/\/+$/, '');
  const fromHome = (rel: string) => `${base}/${rel}`;
  const shared = [...CREDENTIALS, ...AGENT_CLIS, ...HISTORIES, ...KODA_HOME];
  const specific =
    platform === 'darwin'
      ? DARWIN
      : platform === 'win32'
        ? WIN32
        : [...LINUX_BROWSERS, ...LINUX_DATA, ...LINUX_SANDBOXED_APPS];
  const out = [...shared, ...specific].map(fromHome);
  out.push(...redirected([...shared, ...specific], env));
  if (platform !== 'win32') out.push(...ABSOLUTE_POSIX);
  out.push(dataDir.replace(/\\/g, '/'));
  return [...new Set(out)];
}

/** `~`-relative user entries (`guardrails.denylistExtra`) made absolute. */
export function expandDenyEntries(entries: readonly string[], home: string): string[] {
  return entries.map((entry) => {
    if (entry === '~') return home;
    if (entry.startsWith('~/') || entry.startsWith('~\\')) return `${home}/${entry.slice(2)}`;
    return entry;
  });
}
