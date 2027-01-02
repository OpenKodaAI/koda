import { lineWords, programBase } from './command';
import { POSIX_SHELLS } from './names';
import { runsItsInput } from './stdin';
import type { CommandLine, Word } from './types';

/**
 * What an opaque `win32` line hides (L09 §5.7.4, R5842). The PowerShell tokenizer reads one plain
 * command, so a longer line is judged by its text. Quotes, backticks and carets do not count, and a
 * word inside a string is a word of the line: that asks too often and not too little.
 */

/** `& $x`, `. {`, `[IO.File]::Delete`, `$x.Invoke()`, `(gi x).Delete()`, `% Delete`, `iex`. */
const HIDES =
  /(^|[\s;|(])[&.]\s*[$({"']|::|\.\s*["']?(invoke|delete)|(%|\bforeach(-object)?)\s+(-\w+\s+)?["']?delete|\biex\b/i;
/** A start with the rights of an administrator, or of something that stands in a variable. */
const STARTS_UNKNOWN =
  /\s-verb?\s+["']?runas|\b(start-process|saps|start|invoke-command|icm|start-(thread)?job|sajb)\b[^;|\n]*\$/i;
/** PowerShell takes each beginning of `-EncodedCommand`, and `-ec`, after any of its dashes. */
const ENCODED = new RegExp(
  `[-/\\u2013-\\u2015](ec|${Array.from('encodedcommand', (_, k) => 'encodedcommand'.slice(0, k + 1)).join('|')})([\\s:"',]|$)`,
  'i',
);
/** The text that a shell runs stands in a variable: `bash -c "$X"`, `pwsh -Command $x`. */
const TEXT_IN_VARIABLE = /\s[-/][a-z]*c[a-z]*[\s:]+["'(]*\$/i;

const POWERSHELL = new Set(['powershell', 'pwsh']);
/** Programs that start the program in their arguments. `sudo` and `wsl` alone start a shell. */
const STARTS = new Set(['start-process', 'start-job', 'runas', 'env', 'busybox', 'winpty']);
const STARTS_SHELL = new Set(['wsl', 'sudo', 'gsudo']);
const SHELLS = new Set([...POSIX_SHELLS, ...POWERSHELL, ...STARTS_SHELL, 'cmd', 'fish']);

/** Options with a value that say how PowerShell or `wsl` starts, and not what it runs. */
const HOW =
  /^[-/](ex|ep|w|inp|if|o|config|psc|cus|se)[a-z]*$|^[-/]v(e[a-z]*)?$|^(-d|--distribution|-u|--user|--cd)$/i;
const INFO = /^([-/](\?|h|help|v|version)|--(help|version|list|status))$/i;

const starts = (word: string) => {
  const base = programBase(word, 'win32');
  return STARTS.has(base) || STARTS_SHELL.has(base);
};
const plainWord = (text: string): Word => ({ text, literal: true, glob: false, assignment: null });

/** `cmd` and `powershell -ExecutionPolicy Bypass` read their commands from the pipe. */
function readsCommands(base: string, args: readonly string[]): boolean {
  if (args.length === 1 && INFO.test(args[0] ?? '')) return false;
  if (base === 'cmd') return !args.some((arg) => /^\/[ckr]/i.test(arg));
  if (!POWERSHELL.has(base) && !STARTS_SHELL.has(base))
    return runsItsInput({ base, args: args.map(plainWord) });
  const rest = args.filter((_, k) => !HOW.test(args[k - 1] ?? ''));
  return rest.every((arg) => /^[-/]/.test(arg)) || rest.includes('-');
}

/** A part of the line, between two separators, starts a shell or an interpreter without a script. */
function startsReader(part: string): boolean {
  const words = part.split(/\s+/).filter((word) => word !== '');
  return words.some(
    (word, k) =>
      (k === 0 || words.slice(0, k).some(starts)) &&
      readsCommands(programBase(word, 'win32'), words.slice(k + 1)),
  );
}

const isWinShell = (word: string) => SHELLS.has(word);
const NO_NAMES: ReadonlySet<string> = new Set();

/** The same for a line that starts with a shell or with a program that starts another. */
export function winShellHides(line: CommandLine, names: ReadonlySet<string>): boolean {
  const base = line.commands[0]?.base ?? '';
  // The program after `Start-Process` is a word of the line, which the table reads itself.
  return isWinShell(base) ? winHides(line, names) : STARTS.has(base) && winHides(line, NO_NAMES);
}

/** True when the words of the line do not say what runs, or name a program of the table. */
export function winHides(line: CommandLine, names: ReadonlySet<string>): boolean {
  const { raw } = line;
  if (raw === undefined || line.commands.some((c) => !c.program?.literal)) return true;
  if (HIDES.test(raw) || STARTS_UNKNOWN.test(raw)) return true;
  // What PowerShell and `cmd` drop: ie`x, r^d, r"m".
  const plain = raw.replace(/[`^"']/g, '');
  const words = [...line.words, ...lineWords(plain, 'win32')];
  const shells = words.filter(isWinShell);
  // A POSIX shell drops a backslash too.
  if (shells.length > 0) words.push(...lineWords(plain.replaceAll('\\', ''), 'win32'));
  if (words.some((word) => names.has(word))) return true;
  if (shells.some((shell) => POWERSHELL.has(shell)) && ENCODED.test(raw)) return true;
  if (shells.length > 0 && TEXT_IN_VARIABLE.test(raw)) return true;
  return plain.split(/[;|&\n\r(){}]/).some(startsReader);
}
