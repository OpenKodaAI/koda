import { isAbsolute, join, parse, relative, sep } from 'node:path';
import { KodaError } from '../kernel';
import type { AgentFs, AgentSettings, FolderTrust } from './ports';
import { slugOf } from './names';

/**
 * Output and extra folders (L10 §5.2, §5.5). Paths are compared after `realpath` of their nearest
 * existing ancestor.
 */

export interface FolderDeps {
  fs: AgentFs;
  settings: AgentSettings;
  trust: FolderTrust;
  /** The data directory (L02 §5.1): never an agent folder. */
  dataDir: string;
}

/** `inner` is `outer` or inside it. */
export function isInside(inner: string, outer: string): boolean {
  const rel = relative(outer, inner);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel) && rel.split(sep)[0] !== '..');
}

/**
 * Directories of the L09 §5.9 path denylist that exist at M1, under the home directory. L09 (M3)
 * owns the full list; until then this covers SSH and GPG keys, cloud and CLI credentials, and the
 * macOS keychains.
 */
const HOME_DENYLIST = [
  '.ssh',
  '.gnupg',
  '.aws',
  '.azure',
  '.kube',
  '.docker',
  join('.config', 'gcloud'),
  join('.config', 'gh'),
  '.claude',
  '.codex',
  join('Library', 'Keychains'),
];

export async function workspaceRoot(deps: FolderDeps): Promise<string> {
  return deps.settings.workspaceFolder() ?? join(await deps.fs.homeDir(), 'Koda');
}

function expandHome(path: string, home: string): string {
  if (path === '~') return home;
  if (path.startsWith('~/') || path.startsWith('~\\')) return join(home, path.slice(2));
  return path;
}

/** `inner` is `outer` or inside it, case-folded when the file system is. */
function within(fs: AgentFs, inner: string, outer: string): boolean {
  return fs.caseInsensitive
    ? isInside(inner.toLowerCase(), outer.toLowerCase())
    : isInside(inner, outer);
}

/** `a` and `b` overlap: one is the other or inside it. */
function overlaps(fs: AgentFs, a: string, b: string): boolean {
  return within(fs, a, b) || within(fs, b, a);
}

/** `<workspace>/agents`, the parent of default output folders (§5.2); awaited before a write. */
export async function agentsRoot(deps: FolderDeps): Promise<string> {
  return join(await workspaceRoot(deps), 'agents');
}

/**
 * §5.2 default output folder `<root>/<slug>`: `-2`, `-3`… is appended while the folder is inside
 * or an ancestor of a folder another agent owns (its output or an extra folder), or exists and is
 * not empty. Synchronous, so callers pick it inside the write transaction with `owned` read
 * there. An owned folder that contains `root` itself cannot be escaped by a suffix and is not
 * considered (checkDir refuses such a folder, §5.5).
 */
export function pickOutputDir(
  deps: FolderDeps,
  root: string,
  name: string,
  owned: readonly string[],
): string {
  const { fs } = deps;
  const base = join(root, slugOf(name));
  const rootReal = fs.resolve(root);
  const ownedReal = owned.map((p) => fs.resolve(p)).filter((p) => !within(fs, rootReal, p));
  const taken = (path: string) => {
    const real = fs.resolve(path);
    return (
      ownedReal.some((o) => overlaps(fs, real, o)) || (fs.exists(path) && !fs.isEmptyDir(path))
    );
  };
  let candidate = base;
  for (let n = 2; taken(candidate); n += 1) candidate = `${base}-${n}`;
  return candidate;
}

export type DirReason = 'dirInvalid' | 'dirForbidden' | 'dirNotWritable';

function invalidDir(reason: DirReason, field: string): KodaError {
  return new KodaError('storage.invalid_dir', { params: { reason, field } });
}

/**
 * §5.5: accepts an output or extra folder and returns its stored form (absolute, `~` expanded,
 * real path of the nearest existing ancestor). `others` are the folders of the other agents.
 * Refused (`dirForbidden`): a root, the home directory, a denied folder, anything inside or an
 * ancestor of one, of another agent's folder, or of `<workspace>/agents` (so the workspace folder
 * itself). Fails `storage.invalid_dir` (`params.reason`) or
 * `folder.untrusted` (`params.path`, `params.files`).
 */
export async function checkDir(
  deps: FolderDeps,
  input: { path: string; access: 'read' | 'write'; field: string },
  others: readonly string[],
): Promise<string> {
  const { fs } = deps;
  const home = await fs.homeDir();
  const expanded = expandHome(input.path.trim(), home);
  if (!isAbsolute(expanded)) throw invalidDir('dirInvalid', input.field);
  const real = fs.resolve(expanded);
  const realHome = fs.resolve(home);
  if (real === parse(real).root || within(fs, realHome, real)) {
    throw invalidDir('dirForbidden', input.field);
  }
  const workspace = fs.resolve(await workspaceRoot(deps));
  const forbidden = [
    fs.resolve(deps.dataDir),
    ...HOME_DENYLIST.map((d) => fs.resolve(join(home, d))),
    ...others.map((o) => fs.resolve(o)),
  ];
  if (forbidden.some((d) => overlaps(fs, real, d))) throw invalidDir('dirForbidden', input.field);
  if (within(fs, join(workspace, 'agents'), real)) throw invalidDir('dirForbidden', input.field);
  if (!fs.accessible(real, input.access)) throw invalidDir('dirNotWritable', input.field);
  if (!within(fs, real, workspace) && !(await deps.trust.isTrusted(real))) {
    const files = await deps.trust.configFiles(real);
    throw new KodaError('folder.untrusted', {
      // What the question about it shows (L03 §5.13): the folder as it is on disk, and its files.
      params: { field: input.field, path: real, files: files.join(', ') },
    });
  }
  return real;
}

/**
 * The part of `checkDir` that depends on other agents, for the re-check inside the write
 * transaction: `real` (a stored form) may not overlap any of `others`.
 */
export function assertApart(
  deps: FolderDeps,
  real: string,
  others: readonly string[],
  field: string,
): void {
  if (others.some((o) => overlaps(deps.fs, real, deps.fs.resolve(o)))) {
    throw invalidDir('dirForbidden', field);
  }
}
