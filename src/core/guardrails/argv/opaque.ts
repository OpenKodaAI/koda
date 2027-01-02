import { resolveAgainst } from '../paths/scope';
import { POSIX_SHELLS } from './names';
import type { PathJudge } from './judge';
import type { CommandLine, SimpleCommand, Word } from './types';
import { runsItsInput } from './stdin';
import { unwrap } from './wrappers';

/**
 * What can still be told about a line that no rule can describe (L09 §5.7.4, R5842). `cd x && …`, a
 * loop, `$(…)`, a second line or `npm ci && npm test` are opaque: a rule cannot name them and they
 * are never read-only. That alone does not make them destructive. Step 21 asks for the ones that
 * hide the program that runs, and for the ones with a destructive part, wherever it stands.
 */

/** Words of the shell that stand before a command: `do rm x`, `if test x`, `! x`, `{ x`. */
const BEFORE = new Set(['do', 'then', 'else', 'elif', 'if', 'while', 'until', '!', '{', 'exec']);
/** Words of the shell that start no command themselves. */
const NO_PROGRAM = new Set(['for', 'case', 'select', 'function', 'done', 'fi', 'esac', '}', '[[']);

const NOWHERE = '/';

/** The judge as it is inside each command: `cd /x && rm -rf y` deletes `/x/y`. */
function following(judge: PathJudge) {
  let here: string | null | undefined;
  return {
    now(): PathJudge {
      if (here === undefined) return judge;
      const dir = here;
      return {
        ...judge,
        resolve: (text) => (dir === null ? NOWHERE : resolveAgainst(dir, text)),
      };
    },
    passed(command: SimpleCommand): void {
      const base = command.base ?? '';
      if (!['cd', 'pushd', 'popd'].includes(base)) return;
      const [to] = command.args.filter((a) => !/^-./.test(a.text));
      here = base !== 'popd' && to?.literal && to.text !== '-' ? this.now().resolve(to.text) : null;
    },
  };
}

/** The command after the words of the shell before it, or null when none starts here. */
function started(command: SimpleCommand): SimpleCommand | null {
  let current = command;
  while (BEFORE.has(current.base ?? '')) {
    const [program, ...args] = current.args;
    if (!program) return null;
    const cut = program.text.lastIndexOf('/');
    const base = program.text.slice(cut + 1);
    current = { ...current, program, name: program.text, base, args, inner: [] };
  }
  return current.program === null || NO_PROGRAM.has(current.base ?? '') ? null : current;
}

/** Programs that start a shell or a program which the words of the line do not say. */
const STARTS_A_SHELL = new Set(['sudo', 'doas', 'su', 'script', 'csh', 'tcsh', 'fish', 'posh']);
/** Keys of `git -c` whose value is a command, or the name of one (`alias.p=push`). */
const GIT_RUNS =
  /(^|\s)(-c|--config-env)[\s=]*[^\s=]*(alias\.|command|pager|editor|helper|external|textconv|cmd|hook|fsmonitor|program|askpass|include|driver|process|smudge|clean)/i;
const GIT_EXEC = /^--exec-path=/;
/** `f=-rf`, `a="--force"`: the options of a command under another name. */
const NAMED_OPTION = /(^|[\s;&|(])[A-Za-z_]\w*\+?=["']?[-+:]\S/;

function hides({ base, args, inner }: SimpleCommand): boolean {
  if (STARTS_A_SHELL.has(base ?? '') && inner.length === 0) return true;
  if (base !== 'git') return false;
  return (
    GIT_RUNS.test(args.map((a) => a.text).join(' ')) || args.some((a) => GIT_EXEC.test(a.text))
  );
}

/** An operand whose text says what it is: a name, or a pattern in a known folder (`dist/*.js`). */
const tells = ({ text, literal, glob, opaque }: Word) =>
  !opaque && isAscii(text) && (literal || (glob && !/[$`{}~]/.test(text)));
const isAscii = (text: string) => !/[^\x20-\x7e]/.test(text);

/**
 * `rm`, `chmod` and `chown` of something that the line does not name. It may be anywhere, and a
 * word that is not literal may even be the option that makes the command recursive.
 */
function actsOnUnknown({ base, args }: SimpleCommand): boolean {
  if (base === 'rm') return args.every((a) => a.text.startsWith('-')) || !args.every(tells);
  return (base === 'chmod' || base === 'chown') && !args.every(tells);
}

const isCommandFlag = (word: Word) => /^-[A-Za-z]*c[A-Za-z]*$/.test(word.text);

/** What a shell in the line runs: its `-c` text, `hidden` when nobody can read it. */
function ofShell(command: SimpleCommand, line: CommandLine): string | 'hidden' | null {
  const { args, pipeline, redirects } = command;
  const flag = args.findIndex(isCommandFlag);
  if (flag >= 0) {
    const text = args[flag + 1];
    return text?.literal ? text.text : 'hidden';
  }
  if (args.some((a) => !a.text.startsWith('-'))) return null; // a script file, as any program
  const at = line.commands.findIndex((c) => c === command || c.pipeline === pipeline);
  const fed = line.commands[at] !== command;
  // The lines of a here-document stand in the line, so they are read as commands of it.
  return !fed && redirects.length > 0 && redirects.every((r) => r.target?.literal)
    ? null
    : 'hidden';
}

/** `names` that stand anywhere in the text, each with what follows it up to the end of its part. */
function partsFrom(raw: string, names: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (const match of raw.matchAll(/[A-Za-z][A-Za-z0-9_.-]*/g)) {
    const name = match[0];
    if (!names.has(name) && !name.startsWith('mkfs')) continue;
    // What a download is piped into belongs to it.
    const end = name === 'curl' || name === 'wget' ? /[)`\n;&]/ : /[)`\n;|&]/;
    out.push(raw.slice(match.index).split(end, 1)[0] ?? '');
  }
  return out;
}

const SHELLS = [...POSIX_SHELLS, 'fish'].join('|');
/** `… | sh`, also inside `$(…)`: what runs is what the pipe carries. */
const PIPED_SHELL = new RegExp(
  `\\|&?\\s*(?:(?:sudo|env|exec|command|nohup)\\s+|[^\\s|;&()]*/)*(?:${SHELLS})(?:\\s+-s?)?\\s*(?:[);&|\\n\`]|$)`,
);

export interface OpaqueChecks {
  /** Program names of the dangerous-pattern table. */
  names: ReadonlySet<string>;
  /** The dangerous-pattern table for one command. */
  dangerous(command: SimpleCommand, line: CommandLine, judge: PathJudge): boolean;
  parse(text: string): CommandLine;
  /** The whole judgement again, for the text that a shell in the line runs. */
  again(line: CommandLine, judge: PathJudge): boolean;
}

/** Step 21 for an opaque POSIX line. */
export function opaqueDanger(line: CommandLine, judge: PathJudge, checks: OpaqueChecks): boolean {
  const { raw } = line;
  // Over the limit of the parser, or with a NUL: nothing was read.
  if (raw === undefined || (line.commands.length === 0 && raw.trim() !== '')) return true;
  if (PIPED_SHELL.test(raw) || NAMED_OPTION.test(raw)) return true;
  const place = following(judge);
  for (const top of line.commands) {
    const command = started(top);
    if (command) {
      if (judged(command, line, place.now(), checks)) return true;
      place.passed(command);
    }
  }
  // Inside `$(…)`, backticks and quotes, where the parser does not look.
  return partsFrom(raw, checks.names).some((text) => {
    const part = checks.parse(text);
    return part.commands.some((c) => checks.dangerous(c, part, place.now()));
  });
}

function judged(
  command: SimpleCommand,
  line: CommandLine,
  judge: PathJudge,
  checks: OpaqueChecks,
): boolean {
  const base = command.base ?? '';
  // `[` is a program that the lexer also reads as the start of a pattern.
  const named = command.program?.literal || base === '[';
  if (!named || base === '' || base === 'eval') return true;
  if (['source', '.'].includes(base) && !command.args[0]?.literal) return true;
  if (POSIX_SHELLS.has(base)) {
    const text = ofShell(command, line);
    if (text === 'hidden') return true;
    if (text !== null) return checks.again(checks.parse(text), judge);
  }
  // Code of a here-document is no command of the line, and code from a pipe cannot be read.
  if (runsItsInput(command)) {
    if (!command.redirects.some((r) => r.op === 'other')) return true;
    if (line.words.some((word) => checks.names.has(word))) return true;
  }
  if (hides(command) || actsOnUnknown(command)) return true;
  if (checks.dangerous(command, line, judge)) return true;
  if (command.inner.length === 0 && unwrap(base, command.args, line.target)?.opaque) return true;
  return command.inner.some((inner) => judged(inner, line, judge, checks));
}
