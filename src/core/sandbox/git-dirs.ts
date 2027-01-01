import {
  constants,
  openSync,
  closeSync,
  fstatSync,
  readSync,
  realpathSync,
  lstatSync,
} from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

/**
 * The gitdirs whose internals a sandboxed command may not write (L09 §5.9 git row, §5.10): for
 * each write root, `<root>/.git` when it is a directory; when it is a file (a linked worktree or
 * a submodule checkout, `gitdir: <path>`), the gitdir it names **and** that gitdir's common dir
 * (`commondir`), which holds the shared `config` and `hooks` a planted hook would run from. Every
 * entry is a realpath; a root without a repository adds nothing. Read errors add nothing: the
 * write root itself stays the boundary, and `.git` under it is still denied by name in G's paths.
 */
export function gitDirsOf(writeRoots: readonly string[]): string[] {
  const out = new Set<string>();
  for (const root of writeRoots) {
    const dotGit = join(root, '.git');
    const kind = kindOf(dotGit);
    if (kind === 'dir') {
      add(out, dotGit);
    } else if (kind === 'file') {
      const named = gitdirLine(readText(dotGit));
      if (named === null) continue;
      const gitDir = isAbsolute(named) ? named : resolve(root, named);
      add(out, gitDir);
      const common = readText(join(gitDir, 'commondir'))?.trim();
      if (common) add(out, isAbsolute(common) ? common : resolve(gitDir, common));
    }
  }
  return [...out];
}

/** The path of a `.git` file's `gitdir: <path>` line, `null` when there is none. */
export function gitdirLine(text: string | null): string | null {
  if (text === null) return null;
  const match = /^gitdir:[ \t]*(.+?)[ \t]*$/m.exec(text);
  return match?.[1] ?? null;
}

function kindOf(path: string): 'dir' | 'file' | null {
  try {
    const stat = lstatSync(path);
    if (stat.isDirectory()) return 'dir';
    return stat.isFile() ? 'file' : null;
  } catch {
    return null;
  }
}

function readText(path: string): string | null {
  if (kindOf(path) !== 'file') return null;
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > 8192) return null;
    const buf = Buffer.alloc(st.size);
    return buf.toString('utf8', 0, readSync(fd, buf, 0, buf.length, 0));
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function add(out: Set<string>, path: string): void {
  try {
    out.add(realpathSync(path));
  } catch {
    // A dangling gitdir: nothing there to protect.
  }
}
