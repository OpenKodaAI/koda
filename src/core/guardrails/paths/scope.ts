import { hasGitComponent } from '../argv/judge';

/**
 * Component-wise scope comparison (L09 §5.9 step 3) over absolute, already realpathed paths:
 * never a string prefix (`/a/bc` is not inside `/a/b`), case-insensitive on macOS and Windows.
 */

export interface ScopeRoots {
  /** Realpaths readable by the run (§5.9 table). */
  read: readonly string[];
  /** Realpaths writable by the run. */
  write: readonly string[];
  /** Realpathed denylist (built-in plus `guardrails.denylistExtra`). */
  denylist: readonly string[];
  /** The session working root, for relative operands. */
  cwd: string;
  caseInsensitive: boolean;
}

export function components(path: string): string[] {
  return path
    .replace(/\\/g, '/')
    .split('/')
    .filter((part) => part.length > 0 && part !== '.');
}

function key(part: string, caseInsensitive: boolean): string {
  const nfc = part.normalize('NFC');
  return caseInsensitive ? nfc.toLowerCase() : nfc;
}

/** True when `path` equals `root` or is below it, component by component. */
export function isWithin(path: string, root: string, caseInsensitive: boolean): boolean {
  const p = components(path);
  const r = components(root);
  if (r.length > p.length) return false;
  for (let i = 0; i < r.length; i++) {
    if (key(r[i] ?? '', caseInsensitive) !== key(p[i] ?? '', caseInsensitive)) return false;
  }
  // A Windows drive root must match its drive (`C:` vs `D:` already compared above).
  return true;
}

export function samePath(a: string, b: string, caseInsensitive: boolean): boolean {
  return isWithin(a, b, caseInsensitive) && isWithin(b, a, caseInsensitive);
}

export const inAny = (path: string, roots: readonly string[], ci: boolean) =>
  roots.some((root) => isWithin(path, root, ci));

/**
 * `path` with trailing dots and spaces dropped from each component, as Win32 opens names. The
 * denylist also matches this spelling, on every platform (it only ever denies more), so a path
 * that step 1 did not see (a lexical fallback, another layer's check) cannot reach `~\.ssh.`.
 */
export function win32Spelling(path: string): string {
  const parts = components(path).map((part) => part.replace(/[. ]+$/, '') || part);
  return /^[A-Za-z]:$/.test(parts[0] ?? '') ? parts.join('/') : `/${parts.join('/')}`;
}

export function isDenylisted(path: string, scope: ScopeRoots): boolean {
  const ci = scope.caseInsensitive;
  return inAny(path, scope.denylist, ci) || inAny(win32Spelling(path), scope.denylist, ci);
}

export function insideGit(path: string): boolean {
  return hasGitComponent(path);
}

/**
 * Joins a relative operand to the working root and folds `.` and `..` (lexically; the caller
 * realpaths when it can). An absolute operand is folded too: `<root>/../../etc/shadow` must not
 * compare as inside `<root>` (adv-m3 #8).
 */
export function resolveAgainst(cwd: string, text: string): string {
  const absolute = /^[A-Za-z]:[\\/]/.test(text) || text.startsWith('/');
  const base = absolute ? (/^[A-Za-z]:/.test(text) ? text.slice(0, 2) : '/') : cwd;
  const parts = components(base);
  const drive = /^[A-Za-z]:/.test(base);
  for (const part of components(absolute ? text.slice(base === '/' ? 0 : 2) : text)) {
    if (part !== '..') parts.push(part);
    else if (parts.length > (drive ? 1 : 0)) parts.pop();
  }
  return drive ? parts.join('/') : `/${parts.join('/')}`;
}
