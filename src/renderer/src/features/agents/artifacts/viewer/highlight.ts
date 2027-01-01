/** A piece of a highlighted line and its role. */
export interface CodeToken {
  text: string;
  kind: 'keyword' | 'string' | 'comment' | 'number' | 'type' | 'plain';
}

const KEYWORDS = new Set(
  'import export from const let var function return if else for while switch case default new class extends interface type as async await typeof in of true false null undefined'.split(
    ' ',
  ),
);

const PATTERN =
  /(\/\/.*$|\/\*.*?\*\/)|('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_$][\w$]*)/g;

/** A small tokenizer for TS/JS-like code: enough for an artifact preview, no grammar. */
export function highlightLine(line: string): CodeToken[] {
  const tokens: CodeToken[] = [];
  let last = 0;
  for (const match of line.matchAll(PATTERN)) {
    const index = match.index ?? 0;
    if (index > last) tokens.push({ text: line.slice(last, index), kind: 'plain' });
    const [text, comment, string, number, word] = match;
    const kind: CodeToken['kind'] = comment
      ? 'comment'
      : string
        ? 'string'
        : number
          ? 'number'
          : word && KEYWORDS.has(word)
            ? 'keyword'
            : word && /^[A-Z]/.test(word)
              ? 'type'
              : 'plain';
    tokens.push({ text, kind });
    last = index + text.length;
  }
  if (last < line.length) tokens.push({ text: line.slice(last), kind: 'plain' });
  return tokens;
}
