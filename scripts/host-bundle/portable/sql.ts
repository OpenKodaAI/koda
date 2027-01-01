/**
 * What `node:sqlite` does not tell about a statement: its parameters, its first word, and whether
 * another statement follows. SQLite itself has read the text before, so it is known to be right.
 */
export interface Scan {
  /** In lower case. Empty: there is no statement in the text. */
  keyword: string;
  /** How many `?` there are. */
  anonymous: number;
  /** With their sign: `:id`, `@id`, `$id`, `?1`. */
  named: string[];
  /** Something follows the statement. */
  more: boolean;
}

const TOKEN =
  /--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|\?\d*|[:@$#][\p{L}\p{N}_$]+(?:::[\p{L}\p{N}_$]+)*|[\p{L}\p{N}_$]+|;|[^\s;]/gu;

export function scan(sql: string): Scan {
  const found: Scan = { keyword: '', anonymous: 0, named: [], more: false };
  /** The body of a trigger has `;` in it. Such a statement ends with `; END`. */
  const head: string[] = [];
  let before = ['', ''];
  let ended = false;
  for (const [token] of sql.matchAll(TOKEN)) {
    if (token.startsWith('--') || token.startsWith('/*')) continue;
    if (ended) {
      if (token !== ';') return { ...found, more: true };
      continue;
    }
    const word = token.toLowerCase();
    if (token === ';') {
      const trigger = head[0] === 'create' && head.slice(1, 3).includes('trigger');
      if (found.keyword !== '' && (!trigger || (before[0] === ';' && before[1] === 'end')))
        ended = true;
    } else {
      found.keyword ||= word;
      if (head.length < 3) head.push(word);
      if (token === '?') found.anonymous += 1;
      else if (/^[?:@$#]./.test(token) && !found.named.includes(token)) found.named.push(token);
    }
    before = [before[1] ?? '', word];
  }
  return found;
}
