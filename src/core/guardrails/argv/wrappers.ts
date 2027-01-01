import type { ShellTarget, Word } from './types';

/**
 * `WRAPPERS` (L09 §5.7.2, core5#4): the one compiled list used for opacity (command-string
 * wrappers), unwrapping (the inner command is located with each wrapper's option table) and
 * `rule.too_broad`. Names are compared after normalisation (`win32`: lower-cased, aliases
 * resolved, so `start` is `start-process`).
 */

/** Programs that run a command string: the line is opaque. */
const COMMAND_STRING = new Set([
  'sh',
  'bash',
  'rbash',
  'zsh',
  'dash',
  'ksh',
  'mksh',
  'oksh',
  'csh',
  'tcsh',
  'ash',
  'yash',
  'posh',
  'fish',
  'su',
  'script',
  'cmd',
  'powershell',
  'pwsh',
  'wsl',
  'invoke-expression',
  'invoke-command',
  'start-process',
]);

interface OptionTable {
  /** Short or long options without a value. */
  flags: readonly string[];
  /** Options that take a value (next word, or attached). */
  values: readonly string[];
  /** Options that hand the wrapper a command string: the line is opaque. */
  commandString?: readonly string[];
  /** Positional words between the options and the inner command (`timeout DURATION`). */
  positionals?: number;
  /** `nice -10`. */
  numericFlag?: boolean;
  /** `env NAME=value cmd`: leading assignments belong to the inner command. */
  assignments?: boolean;
}

const UNWRAPPING: Readonly<Record<string, OptionTable>> = {
  sudo: {
    flags: ['-A', '-b', '-E', '-H', '-K', '-k', '-n', '-P', '-S', '-s', '-i', '--preserve-env'],
    values: ['-C', '-g', '-h', '-p', '-r', '-t', '-U', '-u', '-D', '-R', '-T', '--user', '--group'],
    assignments: true,
  },
  doas: { flags: ['-n', '-s', '-L'], values: ['-u', '-C'] },
  env: {
    flags: ['-i', '-0', '-v', '--ignore-environment', '--null'],
    values: ['-u', '--unset', '-C', '--chdir'],
    commandString: ['-S', '--split-string'],
    assignments: true,
  },
  xargs: {
    flags: ['-0', '-r', '-t', '-p', '-x', '-o', '--null', '--no-run-if-empty', '--verbose'],
    values: ['-a', '-d', '-E', '-I', '-L', '-n', '-P', '-s', '--arg-file', '--delimiter'],
  },
  nice: { flags: [], values: ['-n', '--adjustment'], numericFlag: true },
  nohup: { flags: [], values: [] },
  timeout: {
    flags: ['--foreground', '--preserve-status', '-v', '--verbose'],
    values: ['-k', '--kill-after', '-s', '--signal'],
    positionals: 1,
  },
  time: { flags: ['-p', '-v', '-a', '--portability', '--verbose'], values: ['-o', '-f'] },
  watch: {
    flags: ['-b', '-c', '-d', '-e', '-g', '-t', '-x', '-p', '--exec', '--no-title'],
    values: ['-n', '--interval'],
  },
  command: { flags: ['-p', '-v', '-V'], values: [] },
  builtin: { flags: [], values: [] },
  setsid: { flags: ['-c', '-f', '-w', '--ctty', '--fork', '--wait'], values: [] },
  stdbuf: { flags: [], values: ['-i', '-o', '-e', '--input', '--output', '--error'] },
  ionice: { flags: ['-t'], values: ['-c', '-n', '-p'] },
  chrt: {
    flags: ['-a', '-b', '-d', '-f', '-i', '-m', '-o', '-r', '-R', '-v', '--all-tasks'],
    values: ['-T', '-P', '-D'],
    positionals: 1,
  },
  flock: {
    flags: ['-s', '-x', '-n', '-u', '-o', '--shared', '--exclusive', '--nonblock', '--unlock'],
    values: ['-w', '-E', '--timeout', '--conflict-exit-code'],
    commandString: ['-c', '--command'],
    positionals: 1,
  },
  busybox: { flags: [], values: [] },
};

/** Programs that can run a command they are given or a file names: `too_broad` only. */
const OTHER = new Set([
  'npx',
  'bunx',
  'pnpm',
  'pnpx',
  'dlx',
  'uvx',
  'python',
  'node',
  'perl',
  'ruby',
  'deno',
  'bun',
  'git',
  'ssh',
  'docker',
  'kubectl',
  'make',
]);

/**
 * Versioned and alternative interpreter names of the `OTHER` group (`python3.12`, `nodejs`,
 * `perl5.36`) and script runners that take code on the command line (`php -r`, `awk`,
 * `osascript -e`): matched by pattern so a version suffix never escapes the list (adv-m3 #14).
 */
const INTERPRETER =
  /^(python[0-9.]*|pypy[0-9.]*|node(js)?|perl[0-9.]*|ruby[0-9.]*|php[0-9.]*|lua[0-9.]*|luajit|[gmn]?awk|busybox|osascript|tclsh[0-9.]*|wish[0-9.]*|rscript|julia|jshell|groovy|ghci|runghc|ts-node|tsx)$/;

const FIND_EXEC = new Set(['-exec', '-execdir', '-ok', '-okdir']);

/** An interpreter that runs a script file or code it is given (`python3`, `node`, `awk` …). */
export function isInterpreter(name: string): boolean {
  return INTERPRETER.test(name.toLowerCase()) || ['python', 'node', 'perl', 'ruby'].includes(name);
}

/** True for every program of the three groups (`rule.too_broad` with `rest: 'any'`). */
export function isWrapperProgram(name: string): boolean {
  return (
    INTERPRETER.test(name.toLowerCase()) ||
    COMMAND_STRING.has(name) ||
    Object.hasOwn(UNWRAPPING, name) ||
    OTHER.has(name) ||
    name === 'find' ||
    name === 'forfiles'
  );
}

const isOption = (text: string, target: ShellTarget) =>
  text.startsWith('-') || (target === 'win32' && text.startsWith('/'));

/** A command-string wrapper in program position (`bash -c`, `cmd /c`, `pwsh …`, `iex`). */
export function isCommandString(name: string, args: readonly Word[], target: ShellTarget): boolean {
  if (!COMMAND_STRING.has(name)) return false;
  if (!['cmd', 'powershell', 'pwsh', 'wsl'].includes(name) && !name.includes('-')) {
    return args.some(
      (a) => a.text === '--command' || /^-[A-Za-z]*c[A-Za-z]*$/.test(a.text) || !a.literal,
    );
  }
  if (name === 'cmd') return args.some((a) => /^\/[ck]/i.test(a.text) || !a.literal);
  // powershell, pwsh, wsl: any argument may be a command or a script (pwsh's first positional is
  // -File), so any argument at all is opaque. Invoke-Expression, Invoke-Command and Start-Process
  // always run what they are given.
  if (name === 'powershell' || name === 'pwsh' || name === 'wsl') return args.length > 0;
  return target === 'win32' || name.includes('-');
}

export interface Unwrapped {
  /** Word slices that are inner commands (program first). */
  inner: Word[][];
  /** The inner command could not be located (unknown option, command string). */
  opaque: boolean;
}

function unwrapWithTable(table: OptionTable, args: readonly Word[]): Unwrapped {
  let i = 0;
  let positionals = table.positionals ?? 0;
  const opaque = { inner: [], opaque: true };
  while (i < args.length) {
    const word = args[i];
    if (!word) break;
    const text = word.text;
    if (text === '--') {
      i++;
      break;
    }
    if (text.startsWith('--')) {
      const name = text.split('=')[0] ?? text;
      if (table.commandString?.includes(name)) return opaque;
      if (table.flags.includes(name)) i++;
      else if (table.values.includes(name)) i += text.includes('=') ? 1 : 2;
      else return opaque;
      continue;
    }
    if (text.startsWith('-') && text.length > 1) {
      if (table.numericFlag && /^-[0-9]+$/.test(text)) {
        i++;
        continue;
      }
      let consumedNext = false;
      for (let j = 1; j < text.length; j++) {
        const option = `-${text.charAt(j)}`;
        if (table.commandString?.includes(option)) return opaque;
        if (table.flags.includes(option)) continue;
        if (table.values.includes(option)) {
          consumedNext = j === text.length - 1;
          break;
        }
        return opaque;
      }
      i += consumedNext ? 2 : 1;
      continue;
    }
    if (table.assignments && word.assignment !== null) break;
    if (positionals > 0) {
      positionals--;
      i++;
      continue;
    }
    break;
  }
  if (positionals > 0 && i >= args.length) return opaque;
  const rest = args.slice(i);
  return { inner: rest.length > 0 ? [rest] : [], opaque: false };
}

function unwrapFind(args: readonly Word[]): Unwrapped {
  const inner: Word[][] = [];
  for (let i = 0; i < args.length; i++) {
    if (!FIND_EXEC.has(args[i]?.text ?? '')) continue;
    const end = args.findIndex((a, k) => k > i && (a.text === ';' || a.text === '+'));
    if (end < 0) return { inner: [], opaque: true };
    inner.push(args.slice(i + 1, end));
    i = end;
  }
  return { inner, opaque: false };
}

/** Locates the inner command(s) of an unwrapping wrapper; `undefined` when `name` is not one. */
export function unwrap(
  name: string,
  args: readonly Word[],
  target: ShellTarget,
): Unwrapped | undefined {
  if (name === 'find') return unwrapFind(args);
  if (name === 'forfiles') {
    return { inner: [], opaque: args.some((a) => /^[/-]c$/i.test(a.text)) };
  }
  const table = Object.hasOwn(UNWRAPPING, name) ? UNWRAPPING[name] : undefined;
  if (!table) return undefined;
  if (name === 'busybox') return { inner: args.length > 0 ? [[...args]] : [], opaque: false };
  if (args.some((a) => !a.literal && isOption(a.text, target))) return { inner: [], opaque: true };
  return unwrapWithTable(table, args);
}
