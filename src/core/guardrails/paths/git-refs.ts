import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/** What the folder of a repository says about its branches and tags, without a process. */
export interface GitRefs {
  /** The branch that is checked out. */
  branch: string | null;
  /** The main branch of each remote, as the clone saw it. */
  main: readonly string[];
  isTag(name: string): boolean;
}

const MOST_BYTES = 16 * 1024 * 1024;

function read(file: string): string {
  try {
    return statSync(file).size > MOST_BYTES ? '' : readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}
const after = (text: string, prefix: string): string | null =>
  text.startsWith(prefix) ? text.slice(prefix.length).trim() : null;

/** The `.git` of a folder: the folder itself, or the one that the file of a worktree names. */
function gitDirOf(folder: string): string | null {
  const path = join(folder, '.git');
  try {
    if (statSync(path).isDirectory()) return path;
  } catch {
    return null;
  }
  const named = after(read(path), 'gitdir: ');
  return named ? resolve(folder, named) : null;
}

export function gitRefs(folder: string): GitRefs | null {
  let dir = gitDirOf(folder);
  for (let at = folder; !dir && dirname(at) !== at; at = dirname(at)) dir = gitDirOf(dirname(at));
  if (!dir) return null;
  const shared = read(join(dir, 'commondir')).trim();
  const common = shared ? resolve(dir, shared) : dir;
  const remotes = join(common, 'refs', 'remotes');
  let names: string[] = [];
  try {
    names = readdirSync(remotes);
  } catch {
    // no remote yet
  }
  const branch = after(read(join(dir, 'HEAD')), 'ref: refs/heads/');
  return {
    // A repository with the newer store of references has only this name in the file.
    branch: branch === '.invalid' ? null : branch,
    main: names.flatMap(
      (name) => after(read(join(remotes, name, 'HEAD')), `ref: refs/remotes/${name}/`) ?? [],
    ),
    isTag: (name) =>
      existsSync(join(common, 'refs', 'tags', name)) ||
      read(join(common, 'packed-refs')).includes(` refs/tags/${name}\n`),
  };
}
