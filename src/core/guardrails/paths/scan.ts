import { readdirSync, realpathSync, statSync, type Dirent } from 'node:fs';
import { basename, join } from 'node:path';
import type { ScanHow } from '../decide/types';
import { isSensitiveName } from './patterns';
import { isWithin } from './scope';

export const SCAN_CAP = 10_000;
/** Folders that tools fill. */
const HELD = new Set(['.git', 'node_modules']);

/** What a link leads to, for a reader that opens it. */
function behind(link: string): { real: string; folder: boolean } | null {
  try {
    return { real: realpathSync(link), folder: statSync(link).isDirectory() };
  } catch {
    return null; // it leads nowhere
  }
}

/** Does a wildcard lead through the folder `name`, which is so many levels below its start? */
function leadsThrough(parts: readonly string[], level: number, name: string): boolean {
  const part = parts[level - 1] ?? '';
  return level < parts.length && (part === name || /[*?[]/.test(part));
}

/**
 * §5.7.3 glob rule: is there a sensitive-pattern file under `dir`, for a reader that gets to it as
 * `how` says? Capped. `over_cap` also says that what the reader reads cannot be told: a link to a
 * folder elsewhere, or a name that the shell would hand on as an option. A file has nothing below.
 *
 * What `node_modules` and `.git` hold counts where a wildcard or a link leads, as from one package of
 * a project to another. A plain walk gives the text of packages there, which is public, and with
 * their number of files every search in a project would ask (R5743).
 */
export function scanSensitive(dir: string, how: ScanHow = {}): 'none' | 'found' | 'over_cap' {
  let seen = 0;
  const { parts = [] } = how;
  const stack = [{ folder: dir, level: 1, held: false }];
  for (let next = stack.pop(); next; next = stack.pop()) {
    const { folder, level, held } = next;
    let entries: Dirent[];
    try {
      entries = readdirSync(folder, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (++seen > SCAN_CAP) return 'over_cap';
      const { name } = entry;
      if (isSensitiveName(name)) return 'found';
      if (how.glob && name.startsWith('-')) return 'over_cap';
      const child = { folder: join(folder, name), level: level + 1, held: held || HELD.has(name) };
      const open = how.follow || leadsThrough(parts, level, name);
      if (entry.isSymbolicLink() && (how.glob || how.follow)) {
        const target = behind(child.folder);
        if (target?.folder && open && !isWithin(target.real, dir, false)) return 'over_cap';
        if (target?.folder && open && !how.follow) stack.push(child);
        if (target && !target.folder && isSensitiveName(basename(target.real))) return 'found';
      }
      // `**` goes down through folders, not through links.
      const deep = parts.slice(0, level).some((part) => part.includes('**'));
      if (entry.isDirectory() && (open || deep || !child.held)) stack.push(child);
    }
  }
  return 'none';
}

/** The entries below `dir` with `/`, links not followed. Nothing over the cap. */
export function namesUnder(dir: string): string[] {
  const out: string[] = [];
  const stack = [''];
  while (stack.length > 0) {
    const current = stack.pop() ?? '';
    let entries: Dirent[];
    try {
      entries = readdirSync(join(dir, current), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const { name } = entry;
      const path = current === '' ? name : `${current}/${name}`;
      if (out.push(path) > SCAN_CAP) return [];
      if (entry.isDirectory() && !HELD.has(name)) stack.push(path);
    }
  }
  return out;
}
