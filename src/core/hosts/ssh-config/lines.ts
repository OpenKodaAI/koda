/**
 * Lines of an OpenSSH client file (`ssh_config(5)`): a keyword, one optional `=`, and arguments that
 * may stand in double quotes. A comment starts at a `#` before an argument.
 */

export interface ConfigLine {
  /** Lower case, because OpenSSH does not look at the case of a keyword. */
  key: string;
  args: string[];
  /** The rest of the line as it stands. `ProxyCommand` takes it so. */
  rest: string;
}

/** One argument after another, or undefined for a quote that never ends. */
export function splitArguments(text: string): string[] | undefined {
  const args: string[] = [];
  let at = 0;
  while (at < text.length) {
    if (/\s/.test(text.charAt(at))) {
      at += 1;
      continue;
    }
    if (text.charAt(at) === '#') break;
    let word = '';
    let quote = '';
    while (at < text.length) {
      const char = text.charAt(at);
      const next = text.charAt(at + 1);
      if (
        char === '\\' &&
        (next === '"' || next === "'" || next === '\\' || (!quote && next === ' '))
      ) {
        word += next;
        at += 2;
        continue;
      }
      if (quote) {
        if (char === quote) quote = '';
        else word += char;
      } else if (char === '"' || char === "'") quote = char;
      else if (/\s/.test(char)) break;
      else word += char;
      at += 1;
    }
    if (quote) return undefined;
    args.push(word);
  }
  return args;
}

export function parseLines(text: string): ConfigLine[] {
  const lines: ConfigLine[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const match = /^\s*([A-Za-z][A-Za-z0-9]*)(?:\s*=\s*|\s+|$)(.*)$/.exec(raw);
    const key = match?.[1];
    if (key === undefined) continue;
    const rest = (match?.[2] ?? '').trim();
    lines.push({ key: key.toLowerCase(), args: splitArguments(rest) ?? [], rest });
  }
  return lines;
}

/** `*` and `?` as in `ssh_config(5)`. Works through the text once, so no pattern can make it slow. */
export function matchesPattern(value: string, pattern: string): boolean {
  let at = 0;
  let p = 0;
  let star = -1;
  let mark = 0;
  while (at < value.length) {
    const wanted = pattern.charAt(p);
    if (p < pattern.length && (wanted === '?' || wanted === value.charAt(at)) && wanted !== '*') {
      at += 1;
      p += 1;
    } else if (wanted === '*') {
      star = p;
      p += 1;
      mark = at;
    } else if (star >= 0) {
      p = star + 1;
      mark += 1;
      at = mark;
    } else return false;
  }
  while (pattern.charAt(p) === '*') p += 1;
  return p === pattern.length;
}

/** One pattern must match and no `!pattern` may. */
export function matchesList(value: string, patterns: readonly string[]): boolean {
  let found = false;
  for (const pattern of patterns) {
    if (pattern.startsWith('!')) {
      if (matchesPattern(value, pattern.slice(1))) return false;
    } else if (matchesPattern(value, pattern)) found = true;
  }
  return found;
}
