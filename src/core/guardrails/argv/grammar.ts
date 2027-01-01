import { READ_ONLY_PROGRAMS } from './readonly';
import type { SimpleCommand, Word } from './types';
import { isInterpreter } from './wrappers';

/**
 * The command-level half of the positive POSIX grammar (L09 §5.7.2; adv-m3 round 2 N5, N6): what
 * a simple command may be for the parser to claim it knows what runs. A command is
 *
 * - `ok`: read exactly;
 * - `exact`: it runs code it is handed (a shell with `-c`, `npx`, `npm exec`, `xargs`, an
 *   interpreter with `-c`/`-e`, `git -c` …). Opaque, but when it is the only command of the line
 *   and every word is literal, an allow rule equal to its full argv (`rest: 'none'`) may match
 *   (§5.7.1), which is what "Always allow" proposes for it;
 * - `opaque`: anything else outside the grammar (a state-changing builtin, a shell reading its
 *   stdin, a non-literal word given to a program the checks read).
 *
 * Opaque never means denied: the line asks (no allow rule, never read-only, never unattended, and
 * step 21 counts it as dangerous; §5.7.4).
 */

export type Verdict = 'ok' | 'exact' | 'opaque';

/** Builtins that change the shell's own state, so later commands no longer run as written. */
const STATE_BUILTINS = new Set([
  'cd',
  'pushd',
  'popd',
  'trap',
  'alias',
  'unalias',
  'export',
  'declare',
  'typeset',
  'local',
  'readonly',
  'eval',
  'exec',
  'source',
  '.',
  'set',
  'shopt',
  'unset',
  'enable',
  'hash',
  'let',
  'read',
  'readarray',
  'mapfile',
  'getopts',
  'shift',
  'fc',
  'bind',
  'complete',
  'compgen',
  'compopt',
  'ulimit',
  'umask',
  'history',
  'disown',
]);

/** Shells and programs that start one (the shell family of §5.7.2). */
export const SHELL_FAMILY = new Set([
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
  'pwsh',
  'powershell',
  'cmd',
  'su',
  'script',
]);

/** Arguments that make a shell read commands from its stdin or interactively. */
const SHELL_STDIN = /^(-|-[A-Za-z]*[si][A-Za-z]*|--login|--interactive)$/;

/** A package manager can dispatch arbitrary code. A script name or an option value is not
 * a stable command prefix. Keep only the documented, literal test invocation extensible. */
const RUNNERS = new Set([
  'npm',
  'pnpm',
  'yarn',
  'bun',
  'deno',
  'pipx',
  'uv',
  'poetry',
  'bundle',
  'go',
  'cargo',
  'pip',
  'pip3',
]);
const TEST_RUNNER = new Set(['npm', 'yarn', 'pnpm']);
const CHANGES_TARGET =
  /^(?:-C|-w|--(?:prefix|cwd|dir|workspace|global|script-shell|node-options|config|userconfig|package))(?:=|$)/i;

export function exactRunner(base: string, args: readonly string[]): boolean {
  if (!RUNNERS.has(base)) return false;
  // Preserve the dedicated publish class, including an assignment before the program.
  if ((base === 'npm' || base === 'cargo') && args[0] === 'publish') return false;
  if (!TEST_RUNNER.has(base) || args[0] !== 'test') return true;
  for (const value of args) {
    if (value === '--') break;
    if (CHANGES_TARGET.test(value)) return true;
  }
  return false;
}

/** Programs whose arguments are always a program to run. */
const ALWAYS_EXEC = new Set(['npx', 'bunx', 'pnpx', 'dlx', 'uvx', 'xargs', 'watch']);

/** Interpreter options that take code on the command line (any unique prefix of the long ones). */
const CODE_SHORT = /^-[A-Za-z]*[ceEprxi][A-Za-z]*$/;
const CODE_LONG = ['--eval', '--print', '--require', '--import', '--loader', '--command'];
/** Interpreter arguments that only print information. */
const INFO = new Set(['--version', '-V', '-v', '--help', '-h', '-version']);

const positional = (args: readonly Word[]) => args.find((a) => !a.text.startsWith('-'));

function interpreterVerdict(base: string, args: readonly Word[]): Verdict {
  if (args.length > 0 && args.every((a) => INFO.has(a.text))) return 'ok';
  // awk's first operand is its program; `-f` names a file instead.
  if (/^[gmn]?awk$/.test(base)) return args.some((a) => a.text === '-f') ? 'ok' : 'exact';
  for (const arg of args) {
    if (!arg.text.startsWith('-') || arg.text === '--') break;
    if (CODE_SHORT.test(arg.text)) return 'exact';
    if (
      CODE_LONG.some((long) => arg.text.length > 2 && long.startsWith(arg.text.split('=')[0] ?? ''))
    )
      return 'exact';
  }
  const script = positional(args);
  // No script, or `-`: the program comes from stdin (a pipe, `<`, the tool's `stdin`).
  if (!script || script.text === '-') return 'opaque';
  return 'ok';
}

function gitVerdict(args: readonly Word[]): Verdict {
  for (const arg of args) {
    if (!arg.text.startsWith('-')) break;
    // `-c alias.p=…`, `--config-env`, `--exec-path=…`: git runs what they name, and an alias
    // hides the subcommand from every check.
    if (/^(-c|--config-env|--exec-path)/.test(arg.text)) return 'opaque';
  }
  return 'ok';
}

/** A program word in an argument position that names a shell (`strace bash -c …`). */
const namesShell = (word: Word): boolean => {
  const text = word.text;
  const base =
    text.startsWith('/') || text.startsWith('./') ? text.slice(text.lastIndexOf('/') + 1) : text;
  return SHELL_FAMILY.has(base) && base !== 'script';
};

/**
 * The verdict for one POSIX simple command (its program's basename `base`). The checks on
 * unwrapping wrappers' inner commands run on each inner command too.
 */
export function commandVerdict(command: SimpleCommand): Verdict {
  const base = command.base ?? '';
  const args = command.args;
  if (STATE_BUILTINS.has(base)) return 'opaque';
  for (const redirect of command.redirects) {
    if (redirect.target && !redirect.target.literal) return 'opaque';
  }
  if (!READ_ONLY_PROGRAMS.has(base) && args.some((a) => !a.literal)) return 'opaque';
  if (args.some(namesShell)) return 'opaque';
  if (SHELL_FAMILY.has(base)) {
    if (args.length === 0 || args.some((a) => SHELL_STDIN.test(a.text))) return 'opaque';
    return 'exact';
  }
  if (ALWAYS_EXEC.has(base)) return 'exact';
  if (base === 'env' && args.some((a) => !a.text.startsWith('-') && a.assignment === null))
    return 'exact';
  if (base === 'find' && args.some((a) => /^-(exec|execdir|ok|okdir)$/.test(a.text)))
    return 'exact';
  if (
    base === 'sudo' &&
    args.some((a) => /^-[A-Za-z]*[si][A-Za-z]*$|^--(shell|login)$/.test(a.text))
  )
    return 'opaque';
  if (base === 'git') return gitVerdict(args);
  if (base === 'make' && args.some((a) => /^(-E|--eval)/.test(a.text))) return 'exact';
  if (
    exactRunner(
      base,
      args.map((arg) => arg.text),
    )
  )
    return 'exact';
  if (isInterpreter(base)) return interpreterVerdict(base, args);
  return 'ok';
}
