import { CONTROL, UNSAFE_QUOTED, isAscii } from './types';
import type { Word } from './types';

/**
 * The PowerShell tokenizer for `win32` targets (L09 §5.7.2, core4#18): command-argument mode of
 * one pipeline-free command. Single-quoted strings are literal (`''` embeds a quote); a
 * double-quoted string is literal only without `` ` `` and `$` (`""` embeds a quote). Anything
 * PowerShell would evaluate makes the line opaque.
 */

const SMART_QUOTES = ['\u2018', '\u2019', '\u201a', '\u201b', '\u201c', '\u201d', '\u201e'];

/**
 * `–r`, `—Force`, `––%` as PowerShell reads them: an en dash, em dash or horizontal bar starts a
 * parameter like `-` does (adv-m3 #17).
 */
const asciiDashes = (token: string): string =>
  token.replace(/^[-\u2013\u2014\u2015]{1,2}/, (dashes) => '-'.repeat(dashes.length));

/** Characters that are opaque outside a literal string. */
const OPAQUE_CHARS = new Set([
  ';',
  '|',
  '&',
  '$',
  '(',
  ')',
  '@',
  '{',
  '}',
  '`',
  '\n',
  '\r',
  '>',
  '<',
  '#',
  ',',
  // PowerShell also reads typographic quotes as quotes: `'a’; rm x; ’b'` closes at `’`. The
  // tokenizer does not model them, so any of them makes the line opaque (adv-m3 #17).
  ...SMART_QUOTES,
]);

const ENCODED_COMMAND = 'encodedcommand';

/**
 * Positive grammar (adv-m3 round 2 N10): PowerShell splits words on Unicode whitespace too and
 * reads look-alike punctuation, so outside a quoted string only printable ASCII is read; a control
 * character (tab, CR, newline …) anywhere, or a separator, format or control character inside a
 * string, makes the line opaque.
 */
export interface PwshTokens {
  words: Word[];
  opaque: boolean;
}

/** `-e`, `-en`, …, `-EncodedCommand`, also with `/`: a prefix of length ≥ 2 with its sigil. */
function isEncodedCommand(token: string): boolean {
  if (!/^[-/]/.test(token) || token.length < 2) return false;
  return ENCODED_COMMAND.startsWith(token.slice(1).toLowerCase());
}

export function tokenizePwsh(line: string): PwshTokens {
  const words: Word[] = [];
  let opaque = CONTROL.test(line);
  let i = 0;
  const n = line.length;
  while (i < n) {
    const c = line.charAt(i);
    if (c === ' ' || c === '\t') {
      i++;
      continue;
    }
    let text = '';
    let quoted = false;
    let glob = false;
    while (i < n && line.charAt(i) !== ' ' && line.charAt(i) !== '\t') {
      const d = line.charAt(i);
      if (d === "'" || d === '"') {
        quoted = true;
        i++;
        let closed = false;
        let body = '';
        while (i < n) {
          const e = line.charAt(i);
          if (e === d) {
            if (line.charAt(i + 1) === d) {
              body += d;
              i += 2;
              continue;
            }
            closed = true;
            i++;
            break;
          }
          body += e;
          i++;
        }
        if (!closed) opaque = true;
        if (d === '"' && (body.includes('`') || body.includes('$'))) opaque = true;
        if (SMART_QUOTES.some((q) => body.includes(q))) opaque = true;
        if (UNSAFE_QUOTED.test(body.replace(/[ -~]/g, ''))) opaque = true;
        text += body;
        continue;
      }
      if (OPAQUE_CHARS.has(d) || !isAscii(d)) opaque = true;
      if (d === '*' || d === '?' || d === '[') glob = true;
      text += d;
      i++;
    }
    if (!quoted) text = asciiDashes(text);
    if (!quoted && (text === '--%' || isEncodedCommand(text))) opaque = true;
    // `-Recurse:1`, `-Path:C:\x`: a parameter with an attached value is not read (N10).
    if (!quoted && /^-[^:]+:/.test(text)) opaque = true;
    // A quoted command word is a string expression, not a command: `literal` false marks it.
    // A cmdlet reads an unquoted `~` as the home folder and a wildcard as every match.
    const home = !quoted && text.startsWith('~');
    const literal = !(quoted && words.length === 0) && !glob && !home;
    words.push({ text, literal, glob, assignment: null });
  }
  return { words, opaque };
}
