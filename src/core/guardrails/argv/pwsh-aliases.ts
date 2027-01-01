/**
 * The compiled PowerShell alias table (L09 §5.7.2, core4#18): the built-in aliases of Windows
 * PowerShell 5.1 and PowerShell 7 that name a command, pinned here (not read from the machine; a
 * user's profile aliases are a stated residual, §7). Keys and values are lower-case; matching on
 * `win32` is case-insensitive.
 */

const ALIASES: Readonly<Record<string, string>> = {
  ac: 'add-content',
  cat: 'get-content',
  cd: 'set-location',
  chdir: 'set-location',
  clc: 'clear-content',
  clear: 'clear-host',
  cls: 'clear-host',
  ci: 'copy-item',
  copy: 'copy-item',
  cp: 'copy-item',
  cpi: 'copy-item',
  curl: 'invoke-webrequest',
  del: 'remove-item',
  dir: 'get-childitem',
  echo: 'write-output',
  erase: 'remove-item',
  gc: 'get-content',
  gci: 'get-childitem',
  gi: 'get-item',
  gl: 'get-location',
  gp: 'get-itemproperty',
  gps: 'get-process',
  icm: 'invoke-command',
  iex: 'invoke-expression',
  ii: 'invoke-item',
  ipmo: 'import-module',
  irm: 'invoke-restmethod',
  iwr: 'invoke-webrequest',
  kill: 'stop-process',
  ls: 'get-childitem',
  mi: 'move-item',
  move: 'move-item',
  mv: 'move-item',
  ni: 'new-item',
  ps: 'get-process',
  pwd: 'get-location',
  rd: 'remove-item',
  ren: 'rename-item',
  ri: 'remove-item',
  rm: 'remove-item',
  rmdir: 'remove-item',
  rni: 'rename-item',
  rp: 'remove-itemproperty',
  sajb: 'start-job',
  saps: 'start-process',
  sc: 'set-content',
  si: 'set-item',
  sl: 'set-location',
  sleep: 'start-sleep',
  sp: 'set-itemproperty',
  spps: 'stop-process',
  start: 'start-process',
  type: 'get-content',
  wget: 'invoke-webrequest',
  write: 'write-output',
};

/** Parameters of the cmdlets whose short forms matter to rules and §5.7.4 (unique prefixes). */
const PARAMETERS: Readonly<Record<string, readonly string[]>> = {
  'remove-item': [
    'path',
    'literalpath',
    'filter',
    'include',
    'exclude',
    'recurse',
    'force',
    'credential',
    'stream',
    'confirm',
    'whatif',
  ],
  'get-childitem': ['path', 'literalpath', 'filter', 'include', 'exclude', 'recurse', 'force'],
  'copy-item': ['path', 'literalpath', 'destination', 'recurse', 'force', 'container'],
  'move-item': ['path', 'literalpath', 'destination', 'force'],
  'get-content': ['path', 'literalpath', 'totalcount', 'tail', 'raw', 'encoding'],
  'set-content': ['path', 'literalpath', 'value', 'force', 'encoding'],
};

const EXTENSION = /\.(exe|cmd|bat|ps1)$/;

/** Lower-cases, strips one trailing `.exe`/`.cmd`/`.bat`/`.ps1` and resolves a built-in alias. */
export function normaliseWinProgram(text: string): string {
  const lower = text.toLowerCase().replace(EXTENSION, '');
  return Object.hasOwn(ALIASES, lower) ? (ALIASES[lower] ?? lower) : lower;
}

/**
 * A parameter token (`-r`, `-Fo`, `/s`) of `program` in canonical form: `-recurse` when the token
 * is a unique case-insensitive prefix of a known parameter, otherwise the token lower-cased.
 */
export function normaliseWinParameter(program: string, token: string): string {
  const lower = token.toLowerCase();
  if (!lower.startsWith('-') || lower.length < 2) return lower;
  const known = Object.hasOwn(PARAMETERS, program) ? PARAMETERS[program] : undefined;
  if (!known) return lower;
  const prefix = lower.slice(1);
  const matches = known.filter((p) => p.startsWith(prefix));
  return matches.length === 1 ? `-${matches[0] ?? prefix}` : lower;
}
