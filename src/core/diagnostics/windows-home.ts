const literal = (text: string) => text.replace(/[$()*+.?[\\\]^{|}/]/g, '\\$&');

/** Letters outside of ASCII that the code page of the system does not have become `_`. */
const letters = (text: string) =>
  [...text]
    .map((char) => (/^[\x20-\x7e]$/.test(char) ? literal(char) : `(?:${literal(char)}|_)`))
    .join('');

/**
 * The short name (8.3) that Windows makes for the name of a folder: `ANASOU~1` for `Ana Souza`, or
 * `AN1F3C~1` when the first four are taken. Undefined: the name is short already.
 */
function shortName(name: string): string | undefined {
  if (/^[\w!#$%&'()@^`{}~-]{1,8}(?:\.[\w!#$%&'()@^`{}~-]{1,3})?$/.test(name)) return undefined;
  const clean = name.replaceAll(/[+,;=[\]]/g, '_').replaceAll(' ', '');
  const dot = clean.lastIndexOf('.');
  const base = (dot > 0 ? clean.slice(0, dot) : clean).replaceAll('.', '');
  const ending = dot > 0 ? clean.slice(dot + 1, dot + 4) : '';
  const start = [...base];
  return (
    `(?:${letters(start.slice(0, 6).join(''))}|${letters(start.slice(0, 2).join(''))}[0-9a-f]{4})` +
    `~\\d+${ending && `\\.${letters(ending)}`}`
  );
}

/**
 * A folder of Windows as other programs write it: each name long or short, and the drive as `C:`,
 * as Git Bash (`/c/Users/…`), as WSL (`/mnt/c/Users/…`) or as Cygwin. The source of a pattern.
 */
export function windowsForms(folder: string): string | undefined {
  const [, drive, rest] = /^([A-Za-z]):[\\/](.+)$/.exec(folder) ?? [];
  if (!drive || !rest) return undefined;
  const names = rest.split(/[\\/]+/).map((name) => {
    // A shell puts a backslash before a space, and JSON one more.
    const long = [literal(name).replaceAll(' ', '\\\\{0,4} '), literal(encodeURIComponent(name))];
    const short = shortName(name);
    return `(?:${[...long, ...(short ? [short] : [])].join('|')})`;
  });
  return `(?:${drive}(?::|%3A)|(?:/(?:mnt|cygdrive))?/${drive})[\\\\/]{1,4}${names.join('[\\\\/]{1,4}')}`;
}
