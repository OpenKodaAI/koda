import { CONTROL, UNSAFE_QUOTED, isAscii } from './types';
import type { RedirectOp, Word } from './types';

/**
 * A hand-written lexer for the POSIX grammar of L09 §5.7.2 (no regex backtracking, §8). The
 * grammar is **positive** (adv-m3 round 2, N2/N5/N6): a line is readable only when every
 * character belongs to it — printable ASCII outside quotes (non-ASCII letters only inside quotes),
 * plain words, `'…'`, `"…"` with the escapes bash honours there, `\x` escapes, the plain parameter
 * forms, `NAME=value`/`NAME+=value` assignments, the operators `;` `&&` `||` `|`, the simple
 * redirections (`<`, `>`, `>>`, `>|`, `2>`, `2>>`, `&>`, `&>>`, `2>&1`, `>&2`) and a trailing
 * comment. Anything else (a control character such as CR or a newline, Unicode whitespace, `&`,
 * `|&`, braces, a here-string, another descriptor, a trailing backslash …) sets `opaque`: the
 * lexer still splits the line as well as it can, for the word lookups, but never guesses.
 */

export type Token =
  | { type: 'word'; word: Word }
  | { type: 'op'; op: '|' | '||' | '&&' | ';' | '&' }
  | { type: 'redirect'; op: RedirectOp; needsTarget: boolean };

const NAME_START = /[A-Za-z_]/;
const NAME_CHAR = /[A-Za-z0-9_]/;
const SPECIAL_PARAM = /[?$#@*!\-0-9]/;
/** `${NAME}`, `${#NAME}`, `${1}`, `${@}`: a parameter with no operator. */
const SIMPLE_PARAM = /^#?([A-Za-z_][A-Za-z0-9_]*|[0-9]+|[@*#?$!-])$/;
const META = new Set([' ', '\t', '\n', '\r', '|', '&', ';', '<', '>', '(', ')']);
export interface LexResult {
  tokens: Token[];
  opaque: boolean;
}

export function lexPosix(line: string): LexResult {
  const tokens: Token[] = [];
  let opaque = false;
  let i = 0;
  const n = line.length;
  const at = (k: number) => line.charAt(k);
  if (CONTROL.test(line)) opaque = true;

  /**
   * A redirection at `i` (after its descriptor digits `fd`). Only the simple forms of the
   * grammar are read; every other one (`<<`, `<<<`, `<>`, `<&`, `>&word`, a descriptor other
   * than 0, 1 or 2) makes the line opaque.
   */
  const redirect = (fd: string): void => {
    const c = at(i);
    const push = (op: RedirectOp, needsTarget: boolean, width: number) => {
      if (op === 'other') opaque = true;
      tokens.push({ type: 'redirect', op, needsTarget });
      i += width;
    };
    if (fd !== '' && fd !== '0' && fd !== '1' && fd !== '2') return push('other', true, 1);
    if (c === '<') {
      const next = at(i + 1);
      if (next === '<' || next === '(' || next === '>' || next === '&')
        return push('other', next !== '(', next === '(' ? 1 : 2);
      return push(fd === '' || fd === '0' ? '<' : 'other', true, 1);
    }
    if (fd === '0') return push('other', true, 1);
    const next = at(i + 1);
    if (next === '(') return push('other', false, 1);
    if (next === '&') {
      const dup = at(i + 2);
      const ends = META.has(at(i + 3) || ' ');
      if (fd === '2' && dup === '1' && ends) return push('2>&1', false, 3);
      // `>&2`, `1>&2`: stdout to stderr, a stream and not a file (read like `2>&1`).
      if ((fd === '' || fd === '1') && dup === '2' && ends) return push('2>&1', false, 3);
      return push('other', true, 2);
    }
    const append = next === '>';
    const width = append || next === '|' ? 2 : 1;
    if (fd === '' || fd === '1') return push(append ? '>>' : '>', true, width);
    return push('2>', true, width);
  };

  /**
   * `$` at `i` (unquoted, or inside double quotes when `quoted`). Returns the characters it
   * consumed. Anything bash would evaluate beyond a plain `$NAME`, `${NAME}` or special parameter
   * makes the word opaque (`$(…)`, `$((…))`, `$[…]`, `$'…'`, `$"…"`, `${…}` with an operator,
   * a nested expansion, a quote or a backtick): the lexer does not read it, so it never guesses
   * where the word ends or what runs (adv-m3 guardrails #1, #2).
   */
  const dollar = (quoted: boolean, mark: (opaque: boolean) => void): string => {
    const e = at(i + 1);
    if (e === '(' || e === '[') {
      mark(true);
      return skipBalanced(e === '(' ? '(' : '[', e === '(' ? ')' : ']');
    }
    if (!quoted && e === "'") {
      mark(true);
      return skipAnsiC();
    }
    if (!quoted && e === '"') {
      mark(true);
      i++;
      return '$';
    }
    if (e === '{') {
      const start = i;
      const close = line.indexOf('}', i + 2);
      const body = close < 0 ? '' : line.slice(i + 2, close);
      if (close >= 0 && SIMPLE_PARAM.test(body)) {
        mark(false);
        i = close + 1;
        return line.slice(start, i);
      }
      mark(true);
      return skipBalanced('{', '}');
    }
    if (NAME_START.test(e) || SPECIAL_PARAM.test(e)) mark(false);
    i++;
    return '$';
  };

  /** From the `$` at `i`, past the bracket that matches the next one (quotes skipped). */
  const skipBalanced = (open: string, closeCh: string): string => {
    const start = i;
    i += 2;
    let depth = 1;
    while (i < n && depth > 0) {
      const c = at(i);
      if (c === '\\') i++;
      else if (c === "'") {
        const end = line.indexOf("'", i + 1);
        i = end < 0 ? n : end;
      } else if (c === open) depth++;
      else if (c === closeCh) depth--;
      i++;
    }
    if (depth > 0) opaque = true;
    return line.slice(start, i);
  };

  /** `$'…'` with its backslash escapes (`\'` does not end it). */
  const skipAnsiC = (): string => {
    const start = i;
    i += 2;
    while (i < n && at(i) !== "'") i += at(i) === '\\' ? 2 : 1;
    if (i >= n) opaque = true;
    i = Math.min(i + 1, n);
    return line.slice(start, i);
  };

  const word = (): Word => {
    let text = '';
    let literal = true;
    let glob = false;
    let wordOpaque = false;
    let quotedYet = false;
    let assignment: string | null = null;
    const start = i;
    const mark = (isOpaque: boolean) => {
      literal = false;
      if (isOpaque) {
        wordOpaque = true;
        opaque = true;
      }
    };
    while (i < n && !META.has(at(i))) {
      const c = at(i);
      if (c === '=' && assignment === null && !quotedYet) {
        const head = line.slice(start, i);
        // `NAME+=value` appends: still an assignment, not a program (N5).
        const name = head.endsWith('+') ? head.slice(0, -1) : head;
        if (NAME_START.test(name.charAt(0)) && [...name].every((ch) => NAME_CHAR.test(ch))) {
          assignment = name;
        }
      }
      if (c === "'") {
        quotedYet = true;
        const end = line.indexOf("'", i + 1);
        if (end < 0) {
          mark(true);
          text += line.slice(i + 1);
          i = n;
          break;
        }
        const body = line.slice(i + 1, end);
        if (UNSAFE_QUOTED.test(body.replace(/[ -~]/g, ''))) mark(true);
        text += body;
        i = end + 1;
        continue;
      }
      if (c === '"') {
        quotedYet = true;
        i++;
        let closed = false;
        while (i < n) {
          const d = at(i);
          if (d === '"') {
            closed = true;
            i++;
            break;
          }
          if (d === '\\' && '$`"\\\n'.includes(at(i + 1)) && i + 1 < n) {
            if (at(i + 1) !== '\n') text += at(i + 1);
            i += 2;
            continue;
          }
          if (d === '`') mark(true);
          if (d === '$') {
            text += dollar(true, mark);
            continue;
          }
          if (!isAscii(d) && UNSAFE_QUOTED.test(d)) mark(true);
          text += d;
          i++;
        }
        if (!closed) mark(true);
        continue;
      }
      if (c === '\\') {
        // A trailing backslash is kept by bash as a literal; an escaped non-ASCII character is
        // outside the grammar.
        const next = at(i + 1);
        if (i + 1 >= n || !isAscii(next)) mark(true);
        if (next !== '\n') text += next;
        i += 2;
        continue;
      }
      if (!isAscii(c)) mark(true);
      if (c === '`') mark(true);
      if (c === '$') {
        text += dollar(false, mark);
        continue;
      }
      if (c === '*' || c === '?' || c === '[') {
        glob = true;
        literal = false;
      }
      // Brace expansion is outside the grammar (`rm -{r,f}`); `~` expands at a word's start and
      // after `=` or `:` in assignment-like words, so it is never literal anywhere.
      if (c === '{' || c === '}') mark(true);
      if (c === '~') literal = false;
      text += c;
      i++;
    }
    return wordOpaque
      ? { text, literal: false, glob, assignment, opaque: true }
      : { text, literal, glob, assignment };
  };

  while (i < n) {
    const c = at(i);
    if (c === ' ' || c === '\t') {
      i++;
      continue;
    }
    if (c === '\n' || c === '\r') {
      opaque = true;
      tokens.push({ type: 'op', op: ';' });
      i++;
      continue;
    }
    if (c === '#') {
      while (i < n && at(i) !== '\n') i++;
      continue;
    }
    if (c === '|') {
      if (at(i + 1) === '&') opaque = true;
      if (at(i + 1) === '|') tokens.push({ type: 'op', op: '||' });
      else tokens.push({ type: 'op', op: '|' });
      i += at(i + 1) === '|' || at(i + 1) === '&' ? 2 : 1;
      continue;
    }
    if (c === '&') {
      if (at(i + 1) === '&') {
        tokens.push({ type: 'op', op: '&&' });
        i += 2;
      } else if (at(i + 1) === '>') {
        tokens.push({ type: 'redirect', op: '&>', needsTarget: true });
        i += at(i + 2) === '>' ? 3 : 2;
      } else {
        opaque = true; // a background job is outside the grammar
        tokens.push({ type: 'op', op: '&' });
        i++;
      }
      continue;
    }
    if (c === ';') {
      if (at(i + 1) === ';') opaque = true;
      tokens.push({ type: 'op', op: ';' });
      i++;
      continue;
    }
    if (c === '(' || c === ')') {
      opaque = true;
      i++;
      continue;
    }
    if (c === '<' || c === '>') {
      redirect('');
      continue;
    }
    const digits = /^[0-9]+/.exec(line.slice(i, i + 4));
    if (digits && (at(i + digits[0].length) === '<' || at(i + digits[0].length) === '>')) {
      i += digits[0].length;
      redirect(digits[0]);
      continue;
    }
    tokens.push({ type: 'word', word: word() });
  }
  return { tokens, opaque };
}
