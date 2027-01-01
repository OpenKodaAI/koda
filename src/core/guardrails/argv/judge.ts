import type { GitRefs } from '../paths/git-refs';

/**
 * What the argv checks need to know about paths (L09 §5.7.3, §5.7.4): the session's working
 * root, its read and write roots, and git internals. `decide` builds one per call from the run's
 * roots; tests build one over plain strings.
 */
export interface PathJudge {
  /** The absolute form of a literal operand, resolved against the session working root. */
  resolve(text: string): string;
  /**
   * The realpath of an absolute path (deepest existing ancestor, then the missing rest), so a
   * committed symlink `docs/readme.txt -> ../.env` is checked as `.env` (adv-m3 #8).
   */
  real(abs: string): string;
  inReadRoots(abs: string): boolean;
  inWriteRoots(abs: string): boolean;
  /** True when `abs` is exactly one of the write roots (`rm -rf <root>`). */
  isWriteRoot(abs: string): boolean;
  /** True when `abs` is inside a `.git` directory. */
  insideGit(abs: string): boolean;
  /** The branches and tags of the repository that a folder is in. Null where nobody can tell. */
  gitRefs?(folder: string): GitRefs | null;
}

/** True when `text` has a `.git` component (`.git/config`, `a/.git`). */
export function hasGitComponent(abs: string): boolean {
  return abs.split(/[\\/]/).some((part) => part.toLowerCase() === '.git');
}
