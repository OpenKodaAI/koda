import { matchesGlob } from 'node:path';

/**
 * The subset of `.gitignore` that `list_dir` and the search fallback honour (L08 §5.10): blank
 * lines and `#` comments, `!` negation (last match wins), a trailing `/` (directories only), a
 * leading or inner `/` (anchored to the file's directory), otherwise a match at any depth.
 * A reviewed ripgrep search applies this subset in the Core. Otherwise ripgrep reads its rules.
 */

interface Rule {
  negate: boolean;
  dirOnly: boolean;
  glob: string;
}

export interface IgnoreMatcher {
  /** `path` is relative to the directory holding the `.gitignore`, `/`-separated. */
  ignored(path: string, isDir: boolean): boolean;
  /** What the rules say of exactly this path. Undefined when none of them names it. */
  verdict(path: string, isDir: boolean): boolean | undefined;
}

export function parseGitignore(text: string): IgnoreMatcher {
  const rules: Rule[] = [];
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.replace(/(?<!\\)\s+$/, '');
    if (line === '' || line.startsWith('#')) continue;
    const negate = line.startsWith('!');
    if (negate) line = line.slice(1);
    const dirOnly = line.endsWith('/');
    if (dirOnly) line = line.slice(0, -1);
    const anchored = line.includes('/');
    if (line.startsWith('/')) line = line.slice(1);
    if (line === '') continue;
    rules.push({ negate, dirOnly, glob: anchored ? line : `**/${line}` });
  }
  const matches = (path: string, rule: Rule) =>
    matchesGlob(path, rule.glob) || matchesGlob(path, `${rule.glob}/**`);
  return {
    ignored(path, isDir) {
      let result = false;
      for (const rule of rules) {
        if (rule.dirOnly && !isDir && !matchesGlob(path, `${rule.glob}/**`)) continue;
        if (matches(path, rule)) result = !rule.negate;
      }
      return result;
    },
    verdict(path, isDir) {
      let result: boolean | undefined;
      for (const rule of rules)
        if ((isDir || !rule.dirOnly) && matchesGlob(path, rule.glob)) result = !rule.negate;
      return result;
    },
  };
}

export const NO_IGNORE: IgnoreMatcher = { ignored: () => false, verdict: () => undefined };

/** The first part of a path is empty on POSIX and a drive on Windows. */
const pathOf = (parts: readonly string[]) =>
  parts.length === 1 ? `${parts[0]}/` : parts.join('/');

/**
 * The rules of every folder on the way to a path below `root`, as Git and ripgrep read them: the
 * nearest folder that names it decides, one above the root too, and nothing comes back out of a
 * folder that is ignored. `read` gives the rules of one folder, and is asked once for each.
 */
export function ignoreTree(root: string, read: (folder: string) => Promise<IgnoreMatcher>) {
  const top = root.replaceAll('\\', '/').replace(/\/+$/, '').split('/');
  const rules = new Map<string, Promise<IgnoreMatcher>>();
  const folders = new Map<string, Promise<boolean>>();
  const rulesOf = (folder: readonly string[]) => {
    const path = pathOf(folder);
    const known = rules.get(path) ?? read(path);
    rules.set(path, known);
    return known;
  };
  async function named(below: readonly string[], isDir: boolean): Promise<boolean> {
    const all = [...top, ...below];
    for (let from = all.length - 1; from > 0; from -= 1) {
      const { verdict } = await rulesOf(all.slice(0, from));
      const said = verdict(all.slice(from).join('/'), isDir);
      if (said !== undefined) return said;
    }
    return false;
  }
  return {
    /** `path` is relative to the root, `/`-separated. */
    async ignored(path: string, isDir: boolean): Promise<boolean> {
      const parts = path.split('/');
      for (let to = 1; to < parts.length; to += 1) {
        const folder = parts.slice(0, to);
        const key = folder.join('/');
        const out = folders.get(key) ?? named(folder, true);
        folders.set(key, out);
        if (await out) return true;
      }
      return named(parts, isDir);
    },
    /** A folder that was listed and holds no rules. Nobody has to ask for them. */
    without(folder: string): void {
      const path = pathOf([...top, ...folder.split('/').filter(Boolean)]);
      if (!rules.has(path)) rules.set(path, Promise.resolve(NO_IGNORE));
    },
  };
}
export type IgnoreTree = ReturnType<typeof ignoreTree>;
