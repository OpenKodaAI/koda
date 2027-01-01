import { chmodSync, lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { hashEntry } from './archive-inspect';
import type { ZipEntry } from './zip-read';

/**
 * Copies one `workspace/agents/…` entry of an import (L02 §5.10 `preparing`): only where the
 * target does not exist (a dangling link counts as existing), never with an executable bit, and
 * only inside `<workspace>/agents` as it resolves on disk: `mkdir -p` and `open` follow links,
 * so the deepest existing parent is resolved and must stay under the resolved root, before and
 * after the missing folders are made (review M1 #12).
 */

export type CopyOutcome = 'copied' | 'exists' | 'outside';

function exists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

/** The resolved path of `path`'s deepest existing ancestor (itself when it exists). */
function resolvedAncestor(path: string): string {
  let current = path;
  while (!exists(current)) {
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return realpathSync.native(current);
}

function within(root: string, path: string): boolean {
  return path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);
}

export async function copyWorkspaceEntry(
  zipPath: string,
  entry: ZipEntry,
  agentsRoot: string,
  relative: string,
): Promise<CopyOutcome> {
  mkdirSync(agentsRoot, { recursive: true, mode: 0o755 });
  const root = realpathSync.native(agentsRoot);
  const dest = join(agentsRoot, relative);
  if (exists(dest)) return 'exists';
  const parent = dirname(dest);
  if (!within(root, resolvedAncestor(parent))) return 'outside';
  mkdirSync(parent, { recursive: true, mode: 0o755 });
  if (!within(root, realpathSync.native(parent))) return 'outside';
  await hashEntry(zipPath, entry, dest);
  if (process.platform !== 'win32') chmodSync(dest, 0o644);
  return 'copied';
}
