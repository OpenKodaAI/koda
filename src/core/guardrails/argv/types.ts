/**
 * The parsed shape of a shell line (L09 §5.7.2). Both tokenizers (POSIX and PowerShell) produce
 * it; rules, the read-only classification and the dangerous-pattern table read only this.
 */

export type ShellTarget = 'posix' | 'win32';

/** Both shells treat controls and separators inconsistently even inside quoted words. */
export const CONTROL = /\p{Cc}/u;
export const UNSAFE_QUOTED = /[\p{Z}\p{C}]/u;
export const isAscii = (c: string) => c.charCodeAt(0) < 0x80;

/** One word after quote removal. */
export interface Word {
  text: string;
  /** False when it holds a `$`, a backtick, an unquoted leading `~`, `{`, `}` or a glob. */
  literal: boolean;
  /** An unquoted `*`, `?` or `[`. */
  glob: boolean;
  /** Set for `NAME=value` words whose name part is unquoted: the name. */
  assignment: string | null;
  /**
   * The word holds something the lexer does not read (`$(…)`, `${x:-…}`, `$'…'`, a backtick):
   * the line is opaque, and the word matches no rule token (adv-m3 guardrails #2).
   */
  opaque?: true;
}

export type RedirectOp = '>' | '>>' | '<' | '2>' | '2>&1' | '&>' | 'other';

export interface Redirect {
  op: RedirectOp;
  target: Word | null;
}

export interface SimpleCommand {
  /** Names of the leading `NAME=value` assignments. */
  assignments: string[];
  /** The program word as written; null for an assignment-only command. */
  program: Word | null;
  /**
   * The program name used for matching: as written on POSIX; on `win32` lower-cased, without one
   * trailing `.exe`/`.cmd`/`.bat`/`.ps1`, with the built-in alias resolved (also lower-cased).
   */
  name: string | null;
  /**
   * The program's basename, normalised like `name` (`/usr/bin/git` → `git`, `C:\\x\\CMD.EXE` →
   * `cmd`). Opacity, unwrapping, the dangerous table, publish and `ask` rules read this; allow
   * rules match `name` as written (adv-m3 guardrails #7).
   */
  base: string | null;
  args: Word[];
  redirects: Redirect[];
  /** Index of the pipeline (`|`) the command belongs to. */
  pipeline: number;
  /** Inner commands of an unwrapping wrapper (`timeout 5 rm x`, `find -exec`), outermost first. */
  inner: SimpleCommand[];
}

export interface CommandLine {
  target: ShellTarget;
  /** §5.7.2 opaque: matches no allow rule; ask rules and §5.7.4 match its words. */
  opaque: boolean;
  /** Top-level simple commands as written. */
  commands: SimpleCommand[];
  /** Every name-like token of the line, normalised like `name` (for opaque-line lookups). */
  words: string[];
  /** The line as written, when the parser read it. Absent: too long, or with a NUL. */
  raw?: string;
  /**
   * Set when the line is opaque only because it is one top-level command-string wrapper whose
   * words are all literal (`cmd /c dir`): its full argv, which an allow rule with
   * `rest: 'none'` may match exactly (§5.7.1 "wrappers get the full argv").
   */
  exactArgv?: readonly string[];
}

/** The commands as written plus every inner command of unwrapping wrappers. */
export function expandedCommands(line: CommandLine): SimpleCommand[] {
  const out: SimpleCommand[] = [];
  const visit = (command: SimpleCommand) => {
    out.push(command);
    for (const inner of command.inner) visit(inner);
  };
  for (const command of line.commands) visit(command);
  return out;
}

/**
 * The word reaches the program as its text. PowerShell hands `~` and a wildcard on as written and
 * the command expands them, so a rule may compare the text there. It still compares it with the same
 * characters only: `*` in a rule names a `*` in the line, never what it matches.
 */
export function handedOnAsWritten(word: Word, target: ShellTarget): boolean {
  return word.literal || (target === 'win32' && !word.opaque);
}

export function literalWord(text: string): Word {
  return { text, literal: true, glob: false, assignment: null };
}
