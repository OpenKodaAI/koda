import { parseCommandLine } from './parse';
import type { CommandLine } from './types';

/**
 * A line that only hands another line to a shell (`/bin/zsh -lc 'npm test'`), as Codex writes each of
 * its commands, is that other line (L09 §5.7.2, R5843). Without this no rule for `npm test` would
 * ever match what such a CLI runs, and "Always allow" would save the whole text instead.
 */

const SHELL = /^(?:\/(?:usr\/|usr\/local\/|opt\/homebrew\/)?bin\/)?(?:sh|bash|zsh|dash|ksh)$/;
/** `-i` is not here: an interactive shell reads aliases, so `npm` may be something else. */
const RUNS = /^-(?:c|lc|cl)$/;
const LOGIN = /^(?:-l|--login)$/;

const POWERSHELL =
  /^(?:[a-z]:\\(?:windows\\system32\\windowspowershell\\v1\.0|program files\\powershell\\7)\\)?(?:powershell|pwsh)(?:\.exe)?$/i;
const QUIET = /^-(?:nologo|noprofile)$/i;
const COMMAND = /^-(?:c|command)$/i;

const SPACES = / +/y;
const PLAIN = /[\w@%+=:,./-]+/y;
const SINGLE = /'([^']*)'/y;
/** No `$`, backtick or `!` that is not escaped, and no `\` before the end of a line. */
const DOUBLE = /"((?:[^"\\$`!]|\\[^\n])*)"/y;

/**
 * The words of a line that is nothing but plain and quoted words, or null. Unlike the parser of the
 * grammar it reads more than one line in quotes, because that is how a CLI hands on a script.
 */
function quotedWords(raw: string): string[] | null {
  const words: string[] = [];
  let word: string | undefined;
  let at = 0;
  const take = (pattern: RegExp) => {
    pattern.lastIndex = at;
    const found = pattern.exec(raw);
    if (found) at = pattern.lastIndex;
    return found;
  };
  while (at < raw.length) {
    if (take(SPACES)) {
      if (word !== undefined) words.push(word);
      word = undefined;
      continue;
    }
    const plain = take(PLAIN)?.[0] ?? take(SINGLE)?.[1];
    const text = plain ?? take(DOUBLE)?.[1]?.replace(/\\(["\\$`])/g, '$1');
    if (text === undefined) return null;
    word = (word ?? '') + text;
  }
  return word === undefined ? words : [...words, word];
}

/** The line inside, or null when the shell does anything more, or when its text is not literal. */
export function peeled(line: CommandLine): CommandLine | null {
  const windows = line.target === 'win32';
  const argv = windows ? line.exactArgv : line.raw === undefined ? null : quotedWords(line.raw);
  if (!argv) return null;
  const [program = '', ...rest] = argv;
  if (!(windows ? POWERSHELL : SHELL).test(program)) return null;
  const at = rest.findIndex((word) => !(windows ? QUIET : LOGIN).test(word));
  const [flag = '', text, ...more] = rest.slice(Math.max(at, 0));
  if (!(windows ? COMMAND : RUNS).test(flag) || !text || more.length > 0) return null;
  return parseCommandLine(text, line.target);
}
