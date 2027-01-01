import { normaliseWinProgram } from './pwsh-aliases';
import type { CommandLine, Redirect, ShellTarget, SimpleCommand, Word } from './types';
import { commandVerdict, exactRunner } from './grammar';
import { isCommandString, unwrap } from './wrappers';

/**
 * Builds a `SimpleCommand` from its words and applies the opacity rules of L09 §5.7.2 that look
 * at a single command: dangerous assignments, a non-literal or reserved program, command-string
 * wrappers, and unwrapping wrappers whose inner command cannot be located (recursively).
 */

/**
 * Assignments that make the line opaque: they change what or how a program runs. The §5.7.2 list,
 * plus the names that make an interpreter, a shell or a tool load code or config from elsewhere
 * (adv-m3 #3: a `shell { env }` entry is read exactly like a leading assignment).
 */
export const OPAQUE_ASSIGNMENT =
  /^(PATH|LD_.*|DYLD_.*|NODE_OPTIONS|NODE_PATH|PYTHON.*|BASH_ENV|ENV|PROMPT_COMMAND|IFS|GIT_.*|HOME|SHELL|ZDOTDIR|PERL5OPT|PERL5LIB|PERLLIB|RUBYOPT|RUBYLIB|JAVA_TOOL_OPTIONS|_JAVA_OPTIONS|JDK_JAVA_OPTIONS|npm_config_.*|NPM_CONFIG_.*|.*_PROXY|.*_proxy)$/;

const OPAQUE_PROGRAMS = new Set(['eval', 'exec', 'source', '.']);

/** Shell keywords: compound commands, never a simple command. */
const RESERVED = new Set([
  '!',
  '{',
  '}',
  '[[',
  ']]',
  'if',
  'then',
  'else',
  'elif',
  'fi',
  'for',
  'while',
  'until',
  'do',
  'done',
  'case',
  'esac',
  'function',
  'select',
  'coproc',
]);

/** Depth guard for `sudo sudo sudo …`: past it the line is opaque. */
const MAX_DEPTH = 8;

export interface BuildState {
  opaque: boolean;
  /** A top-level command-string wrapper (`cmd /c dir`): opaque, but an exact rule may match. */
  commandString?: boolean;
}

export function programName(text: string, target: ShellTarget): string {
  return target === 'win32' ? normaliseWinProgram(text) : text;
}

/**
 * The normalised basename of a program word (`/bin/bash` → `bash`, `./rm` → `rm`, on `win32`
 * `C:\\Windows\\System32\\cmd.exe` → `cmd`). Every name-based check reads it, so a path-qualified
 * program never evades one (adv-m3 guardrails #7).
 */
export function programBase(text: string, target: ShellTarget): string {
  const cut =
    target === 'win32'
      ? Math.max(text.lastIndexOf('/'), text.lastIndexOf('\\'))
      : text.lastIndexOf('/');
  return programName(cut < 0 ? text : text.slice(cut + 1), target);
}

export function buildCommand(
  words: readonly Word[],
  redirects: Redirect[],
  pipeline: number,
  target: ShellTarget,
  state: BuildState,
  depth = 0,
): SimpleCommand {
  const assignments: string[] = [];
  let k = 0;
  while (k < words.length && words[k]?.assignment != null) {
    const name = words[k]?.assignment ?? '';
    assignments.push(name);
    if (OPAQUE_ASSIGNMENT.test(name)) state.opaque = true;
    k++;
  }
  const program = words[k] ?? null;
  const args = words.slice(k + 1);
  const command: SimpleCommand = {
    assignments,
    program,
    name: program ? programName(program.text, target) : null,
    base: program ? programBase(program.text, target) : null,
    args,
    redirects,
    pipeline,
    inner: [],
  };
  if (!program || command.base === null) return command;
  const name = command.base;
  if (name === '' || !program.literal || OPAQUE_PROGRAMS.has(name) || RESERVED.has(name))
    state.opaque = true;
  // POSIX: the command-level grammar (§5.7.2, adv-m3 round 2 N5/N6); `exact` is a command that
  // runs code it is handed, matched by a full-argv rule only when it stands alone.
  const verdict =
    target === 'posix'
      ? commandVerdict(command)
      : isCommandString(name, args, target) ||
          exactRunner(
            name,
            args.map((arg) => arg.text),
          )
        ? 'exact'
        : 'ok';
  if (verdict === 'opaque') state.opaque = true;
  if (verdict === 'exact') {
    if (depth === 0) state.commandString = true;
    else state.opaque = true;
  }
  if (depth >= MAX_DEPTH) {
    state.opaque = true;
    return command;
  }
  const unwrapped = unwrap(name, args, target);
  if (unwrapped) {
    if (unwrapped.opaque) state.opaque = true;
    command.inner = unwrapped.inner.map((inner) =>
      buildCommand(inner, [], pipeline, target, state, depth + 1),
    );
  }
  return command;
}

/**
 * The line as it runs with variables the call sets out of band (`shell { env }`): each top-level
 * command carries them as leading assignments (so no allow rule and no read-only class matches),
 * and a name of `OPAQUE_ASSIGNMENT` makes the line opaque (adv-m3 #3).
 */
export function withCallEnv(line: CommandLine, names: readonly string[]): CommandLine {
  if (names.length === 0) return line;
  const out: CommandLine = {
    ...line,
    opaque: line.opaque || names.some((name) => OPAQUE_ASSIGNMENT.test(name)),
    commands: line.commands.map((c) => ({ ...c, assignments: [...names, ...c.assignments] })),
  };
  // An exact full-argv rule never matches a call that also sets variables.
  delete out.exactArgv;
  return out;
}

/** Name-like tokens of a line, for the opaque-line lookups of ask rules and §5.7.4. */
export function lineWords(line: string, target: ShellTarget): string[] {
  return line
    .split(/[^A-Za-z0-9_.-]+/)
    .filter((w) => w.length > 0)
    .map((w) => programName(w, target));
}
