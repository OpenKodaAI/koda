import { sep } from 'node:path';
import { KodaError } from '../kernel';
import type { ScopeGuard, ScopeVerdict } from './ports';

/**
 * The component-wise scope predicate of L09 §5.9 step 3, over roots and a denylist that are
 * already realpathed. G's `paths/` owns the policy (which roots, which denylist); this is the
 * comparison the workspace repeats on the path a handle really resolves to (step 4).
 */
export interface RootsGuardOptions {
  readRoots: readonly string[];
  writeRoots: readonly string[];
  denylist: readonly string[];
  /** macOS and Windows compare case-insensitively. */
  caseInsensitive?: boolean;
}

function components(path: string, fold: boolean): string[] {
  const parts = path.split(/[\\/]+/).filter((p) => p.length > 0);
  return fold ? parts.map((p) => p.toLowerCase()) : parts;
}

/** True when `path` is `root` or below it, compared component by component. */
export function isWithin(path: string, root: string, fold = false): boolean {
  const p = components(path, fold);
  const r = components(root, fold);
  if (r.length > p.length) return false;
  return r.every((part, i) => p[i] === part);
}

/** True when a component of `path` is `.git` (a gitdir; L09 §5.9 "Git internals"). */
export function insideGitDir(path: string): boolean {
  return path.split(/[\\/]+/).some((part) => part.toLowerCase() === '.git');
}

/**
 * Win32 drops trailing dots and spaces when it opens a name (`.ssh.` is `.ssh`). The denylist also
 * matches that spelling on every platform: it only ever denies more.
 */
function win32Spelling(path: string): string {
  return path
    .split(/[\\/]/)
    .map((part) => part.replace(/[. ]+$/, '') || part)
    .join('/');
}

export function rootsGuard(options: RootsGuardOptions): ScopeGuard {
  const fold = options.caseInsensitive ?? false;
  const denied = (path: string) => options.denylist.some((d) => isWithin(path, d, fold));
  return (realPath, access) => {
    if (denied(realPath) || denied(win32Spelling(realPath))) return 'denylisted_path';
    if (access === 'write' && insideGitDir(realPath)) return 'git_internal';
    const roots = access === 'write' ? options.writeRoots : options.readRoots;
    const inRoots =
      roots.some((root) => isWithin(realPath, root, fold)) ||
      (access === 'read' && options.writeRoots.some((root) => isWithin(realPath, root, fold)));
    return inRoots ? 'ok' : 'outside_scope';
  };
}

/** The catalogued failure of a refused verdict. */
export function scopeError(verdict: Exclude<ScopeVerdict, 'ok'>, path: string): KodaError {
  const detail = `path refused: ${path.split(sep).slice(-2).join('/')}`;
  switch (verdict) {
    case 'outside_scope':
      return new KodaError('guardrail.outside_scope', { detail });
    case 'denylisted_path':
      return new KodaError('guardrail.denylisted_path', { detail });
    case 'git_internal':
      return new KodaError('guardrail.denied', { params: { reason: 'git_internal' }, detail });
  }
}

export function assertInScope(guard: ScopeGuard, realPath: string, access: 'read' | 'write') {
  const verdict = guard(realPath, access);
  if (verdict !== 'ok') throw scopeError(verdict, realPath);
}
