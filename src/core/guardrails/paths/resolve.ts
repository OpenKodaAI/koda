import { realpathSync } from 'node:fs';
import { posix, win32 } from 'node:path';
import { KodaError } from '../../kernel';
import { components, inAny, isDenylisted, type ScopeRoots } from './scope';

/**
 * Steps 1–3 of the L09 §5.9 path check: make absolute and NFC, reject malformed paths, realpath
 * the deepest existing ancestor and append the rest (`..` there is rejected), then compare with
 * the realpathed roots and denylist component by component.
 */

export const MAX_PATH = 4_096;
/** Win32 device names, `CONIN$`/`CONOUT$` and the superscript-digit ports included (#25). */
const DEVICE =
  /^(con|prn|aux|nul|conin\$|conout\$|clock\$|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])(\..*)?$/i;

export type PathFlavour = 'posix' | 'win32';

/** The path rules of the machine the Core runs on. */
export const hostFlavour = (platform: NodeJS.Platform = process.platform): PathFlavour =>
  platform === 'win32' ? 'win32' : 'posix';

export interface ResolveOptions {
  cwd: string;
  flavour: PathFlavour;
  /** Realpath of an existing path; injected for tests of other platforms. */
  realpath?: (path: string) => string;
}

const invalid = (detail: string) => new KodaError('guardrail.invalid_path', { detail });

function checkSyntax(text: string, flavour: PathFlavour): void {
  if (text.length === 0) throw invalid('empty');
  if (text.includes('\0')) throw invalid('nul');
  if (text.length > MAX_PATH) throw invalid('length');
  if (flavour !== 'win32') return;
  if (text.startsWith('\\\\?\\') || text.startsWith('//?/')) throw invalid('extended_prefix');
  if (text.startsWith('\\\\') || text.startsWith('//')) throw invalid('unc');
  for (const part of components(text)) {
    if (DEVICE.test(part)) throw invalid('device_name');
    if (part.includes(':') && !/^[A-Za-z]:$/.test(part)) throw invalid('alternate_stream');
    // Win32 drops trailing dots and spaces when it opens a name: `.vault-token.` creates
    // `.vault-token`, which a missing tail appended as written would not match in step 3.
    if (part !== '..' && /[. ]$/.test(part)) throw invalid('trailing_dot_space');
  }
}

const defaultRealpath = (path: string): string => realpathSync.native(path);

function isMissing(error: unknown): boolean {
  const code = (error as { code?: string }).code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/**
 * Step 2: the realpath of the deepest existing ancestor of an absolute, normalised path, with the
 * missing components appended as written. Win32 results use `/` separators.
 */
function realpathDeepest(
  absolute: string,
  flavour: PathFlavour,
  real: (path: string) => string,
): string {
  const lib = flavour === 'win32' ? win32 : posix;
  const rest: string[] = [];
  let current = absolute;
  for (;;) {
    try {
      const base = real(current);
      const joined = rest.length === 0 ? base : lib.join(base, ...rest.reverse());
      return flavour === 'win32' ? joined.replace(/\\/g, '/') : joined;
    } catch (error) {
      if (!isMissing(error)) throw invalid('unresolvable');
      const parent = lib.dirname(current);
      if (parent === current) throw invalid('no_existing_ancestor');
      rest.push(lib.basename(current));
      current = parent;
    }
  }
}

/** Steps 1–2: the absolute realpath a path argument names (the target may not exist yet). */
export function resolvePath(text: string, options: ResolveOptions): string {
  checkSyntax(text, options.flavour);
  const lib = options.flavour === 'win32' ? win32 : posix;
  const absolute = lib.isAbsolute(text) ? text : lib.join(options.cwd, text);
  // `lib.normalize` folds `..` lexically; the original text must not climb out after realpath.
  if (components(text).includes('..')) throw invalid('dot_dot');
  const real = options.realpath ?? defaultRealpath;
  return realpathDeepest(lib.normalize(absolute.normalize('NFC')), options.flavour, real);
}

export type Access = 'read' | 'write';

/** Step 3: the denylist applies in every mode; scope applies when `enforceScope`. */
export function checkScope(
  abs: string,
  scope: ScopeRoots,
  access: Access,
  enforceScope: boolean,
): void {
  if (isDenylisted(abs, scope))
    throw new KodaError('guardrail.denylisted_path', { detail: access });
  if (!enforceScope) return;
  const roots = access === 'read' ? scope.read : scope.write;
  if (!inAny(abs, roots, scope.caseInsensitive)) {
    throw new KodaError('guardrail.outside_scope', { detail: access });
  }
}

export interface RealpathAllOptions {
  /** Defaults to the host's (`hostFlavour()`). */
  flavour?: PathFlavour;
  realpath?: (path: string) => string;
}

/**
 * Realpaths roots and denylist entries the way step 2 realpaths a path argument: the deepest
 * existing ancestor, then the missing rest. A denylist entry that does not exist yet (`~/.vault-
 * token` before its first login) must still match the argument that would create it, which
 * resolves through its ancestors' realpath (macOS `/home` → `/System/Volumes/Data/home`, Windows
 * 8.3 short names and junctions). An entry that cannot be resolved (relative, malformed) is kept
 * as written.
 */
export function realpathAll(paths: readonly string[], options: RealpathAllOptions = {}): string[] {
  const flavour = options.flavour ?? hostFlavour();
  const lib = flavour === 'win32' ? win32 : posix;
  const real = options.realpath ?? defaultRealpath;
  return paths.map((path) => {
    try {
      checkSyntax(path, flavour);
      if (!lib.isAbsolute(path) || components(path).includes('..')) return path;
      return realpathDeepest(lib.normalize(path.normalize('NFC')), flavour, real);
    } catch {
      return path;
    }
  });
}
