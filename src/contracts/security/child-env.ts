// Only actual locale categories are needed at boot. An arbitrary LC_* name may hold a secret.
const LOCALE_ENV = [
  'LC_ALL',
  'LC_CTYPE',
  'LC_COLLATE',
  'LC_MESSAGES',
  'LC_MONETARY',
  'LC_NUMERIC',
  'LC_TIME',
  'LC_PAPER',
  'LC_NAME',
  'LC_ADDRESS',
  'LC_TELEPHONE',
  'LC_MEASUREMENT',
  'LC_IDENTIFICATION',
];

/** L03 §5.5. Both sides of the utility process boundary start from the same allow-list. */
export const BASE_ENV = [
  ...LOCALE_ENV,
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'LANG',
  'TERM',
  'COLORTERM',
  'TZ',
  'TMPDIR',
  'TMP',
  'TEMP',
  'NO_COLOR',
  'FORCE_COLOR',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'no_proxy',
] as const;

export const PLATFORM_ENV: Readonly<Record<string, readonly string[]>> = {
  win32: [
    'SystemRoot',
    'SystemDrive',
    'ComSpec',
    'PATHEXT',
    'WINDIR',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'ProgramFiles',
    'ProgramFiles(x86)',
    'ProgramData',
    'PROCESSOR_ARCHITECTURE',
    'NUMBER_OF_PROCESSORS',
    'OS',
  ],
  linux: [
    'XDG_RUNTIME_DIR',
    'XDG_CONFIG_HOME',
    'XDG_DATA_HOME',
    'XDG_CACHE_HOME',
    'DISPLAY',
    'WAYLAND_DISPLAY',
  ],
  darwin: ['__CF_USER_TEXT_ENCODING'],
};

export function selectBaseEnvironment(
  source: Readonly<Record<string, string | undefined>>,
  platform: string,
  extra: readonly string[] = [],
): Record<string, string> {
  const names = [...BASE_ENV, ...(PLATFORM_ENV[platform] ?? []), ...extra];
  // Windows ignores case, but Core consumers use canonical spellings. Keep only one proxy alias.
  const key = (name: string) =>
    platform === 'win32' ? name.replace(/[a-z]/g, (c) => c.toUpperCase()) : name;
  const allowed = new Map<string, string>();
  for (const name of names) {
    if (!allowed.has(key(name))) allowed.set(key(name), name);
  }

  const env: Record<string, string> = {};
  for (const original of Object.keys(source)) {
    const name = allowed.get(key(original));
    if (name === undefined || Object.hasOwn(env, name)) continue;
    const value = source[Object.hasOwn(source, name) ? name : original];
    if (value !== undefined) env[name] = value;
  }
  return env;
}
