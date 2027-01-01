/**
 * Path globs of `path` rules (L09 §5.7.1): `**` (any depth, including none), `*` and `?` within
 * one component. Compiled to an anchored regex with every other character escaped, so a rule can
 * never carry regex syntax. `~` is expanded by the caller. `dir/**` matches `dir` itself.
 */

const SPECIAL = /[.+^${}()|[\]\\]/g;

export interface GlobOptions {
  caseInsensitive: boolean;
}

/** Only drive paths use backslashes as separators. Keep POSIX names literal. */
export function toSlashes(path: string): string {
  const slashed = path.startsWith('/') ? path : path.replace(/\\/g, '/');
  return slashed.length > 1 ? slashed.replace(/\/+$/, '') : slashed;
}

export function compileGlob(glob: string, options: GlobOptions): RegExp {
  const g = toSlashes(glob);
  let out = '';
  for (let i = 0; i < g.length; i++) {
    const c = g.charAt(i);
    if (c === '*' && g.charAt(i + 1) === '*') {
      const before = i === 0 || g.charAt(i - 1) === '/';
      const after = i + 2 === g.length || g.charAt(i + 2) === '/';
      if (before && after) {
        if (i + 2 === g.length) {
          // `a/**`: `a` itself or anything below it.
          if (out.endsWith('/')) out = `${out.slice(0, -1)}(?:/.*)?`;
          else out += '.*';
        } else {
          out += '(?:.*/)?';
          i++;
        }
        i++;
        continue;
      }
      out += '[^/]*';
      i++;
      continue;
    }
    if (c === '*') out += '[^/]*';
    else if (c === '?') out += '[^/]';
    else out += c.replace(SPECIAL, '\\$&');
  }
  return new RegExp(`^${out}$`, options.caseInsensitive ? 'i' : '');
}

export function globMatches(glob: string, path: string, options: GlobOptions): boolean {
  return compileGlob(glob, options).test(toSlashes(path));
}

/** The static directory a glob starts from (the components before the first wildcard). */
export function globBase(glob: string): string {
  const g = toSlashes(glob);
  const wild = g.search(/[*?]/);
  if (wild < 0) return g;
  const cut = g.lastIndexOf('/', wild);
  if (cut < 0) return '';
  return cut === 0 ? '/' : g.slice(0, cut);
}
