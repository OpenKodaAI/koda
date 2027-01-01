import { accessSync, constants, lstatSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { authenticate, directoryKey } from './cli-ownership';
import { checkExclude, familyPath } from './cli-root';
import { checkouts, type Checkout } from './cli-store';
import { expected } from './cli-tree';
import { exact, unsafe } from './disk';
import { hash } from './files';
import type { Library } from './library';
import type { SkillSession } from './ports';
import { view } from './queries';
import type { Row } from './records';

export interface Verified {
  proof: string;
  stamp: string;
  dir: string;
  paths: string[];
}

// Only metadata crosses the synchronous dispatch boundary. The asynchronous refresh
// brackets its full archive verification with this manifest and physical version.
export function manifestStamp(dir: string, paths: string[]) {
  exact(dir);
  const seen = new Set<string>();
  const entries: string[] = [];
  function add(path: string, folder: boolean) {
    if (seen.has(path)) return;
    seen.add(path);
    const s = lstatSync(path, { bigint: true });
    if (folder ? !s.isDirectory() : !s.isFile() || s.nlink !== 1n) unsafe();
    // Publishing by rename changes the top directory's ctime.
    entries.push(
      [s.dev, s.ino, s.birthtimeNs, s.mode, s.size, s.mtimeNs, path === dir ? '' : s.ctimeNs].join(
        ':',
      ),
    );
  }
  add(dir, true);
  for (const path of paths) {
    const pieces = path.split('/');
    const leaf = pieces.pop();
    if (!leaf) unsafe();
    let parent = dir;
    for (const name of pieces) {
      parent = join(parent, name);
      add(parent, true);
    }
    add(join(parent, leaf), false);
  }
  return hash(JSON.stringify(entries));
}

const materialized = (row: Row) => [
  'SKILL.md',
  ...(row.trusted ? row.files.map((file) => file.path) : []),
];
export function stamp(dir: string, row: Row) {
  return manifestStamp(dir, materialized(row));
}

function installed(dir: string, state: string) {
  const family = dirname(dir);
  const changed = lstatSync(dir, { bigint: true }).ctimeNs;
  return hash([state, directoryKey(family), directoryKey(dirname(family)), changed].join(':'));
}

export function verified(item: Checkout, row: Row, prior?: string): Verified | undefined {
  if (!prior || !item.proof || stamp(item.dir, row) !== prior) return;
  const { dir, proof } = item;
  return { proof, stamp: installed(dir, prior), dir, paths: materialized(row) };
}

/** File metadata alone. An idle check that finds nothing changed has no effect to authorize. */
export function untouched(ready?: ReadonlyMap<string, Verified>) {
  if (!ready) return false;
  try {
    return [...ready.values()].every(
      ({ dir, paths, stamp }) => installed(dir, manifestStamp(dir, paths)) === stamp,
    );
  } catch {
    return false;
  }
}

function writable(path: string) {
  while (!lstatSync(path, { throwIfNoEntry: false })) {
    const parent = dirname(path);
    if (parent === path) return false;
    path = parent;
  }
  exact(path);
  accessSync(path, constants.W_OK | constants.X_OK);
  return true;
}
function supported(lib: Library, agentId: string, session: SkillSession) {
  return lib.enabled(agentId, session).filter((row) => view(lib.ctx, row, agentId).available);
}

function destinations(lib: Library, root: string, rows: Row[]) {
  const { ctx } = lib;
  const known = new Map(checkouts(ctx, root).map((row) => [row.skillId, row]));
  const names = new Set<string>();
  for (const row of rows) {
    const dir = join(root, 'koda-' + row.name);
    if (names.has(dir)) return false;
    names.add(dir);
    if (row.trusted && row.files.some((file) => ctx.blobs.info(file.blobId)?.status !== 'ok'))
      return false;
    if (!lstatSync(dir, { throwIfNoEntry: false })) continue;
    const item = known.get(row.id);
    if (!item || item.dir !== dir) return false;
    authenticate(ctx, 'checkout', item);
  }
  return true;
}
export function canMaterialize(lib: Library, agentId: string, session: SkillSession) {
  const { ctx } = lib;
  const root = familyPath(session);
  const edits = join(session.root, '.koda', 'skill-edits');
  if (
    !ctx.cli?.canGenerate(root) ||
    !ctx.cli.canGenerate(edits) ||
    !writable(root) ||
    !writable(edits)
  )
    return false;
  checkExclude(ctx, session);
  return destinations(lib, root, supported(lib, agentId, session));
}

export function synced(
  lib: Library,
  agentId: string,
  session: SkillSession,
  ready?: ReadonlyMap<string, Verified>,
) {
  if (!ready) return false;
  const root = familyPath(session);
  const known = new Map(checkouts(lib.ctx, root).map((row) => [row.skillId, row]));
  const matches = (row: Row) => {
    const item = known.get(row.id);
    const confirmed = ready.get(row.id);
    return (
      !!item &&
      !!confirmed &&
      item.refs > 0 &&
      item.dir === join(root, 'koda-' + row.name) &&
      item.proof === confirmed.proof &&
      item.version === row.version &&
      item.treeHash === expected(row) &&
      installed(item.dir, stamp(item.dir, row)) === confirmed.stamp
    );
  };
  const enabled = supported(lib, agentId, session);
  return (
    ready.size === enabled.length &&
    (!session.external || known.size === enabled.length) &&
    enabled.every(matches)
  );
}
