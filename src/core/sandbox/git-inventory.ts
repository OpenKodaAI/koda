import type { BigIntStats, Dirent } from 'node:fs';
import { lstat } from 'node:fs/promises';
import { dirname, join, sep } from 'node:path';
import { gitDirsOf } from './git-dirs';
import { GIT_PROTECTED, GIT_REDIRECTS } from './profile';
import { missing, under, walkRoots } from './scan';

/** One file with more than one name. */
export interface LinkedFile {
  /** Its names below the walked folders. */
  paths: string[];
  /** How many it has on the whole disk. */
  names: bigint;
  /** The system sets it with each new name, and no program can set it back. */
  changed: bigint;
}

export interface GitInventory {
  dirs: string[];
  pointers: string[];
  existing: string[];
  aliases: string[];
  /** By device and inode. */
  linked: ReadonlyMap<string, LinkedFile>;
}

const protectedNames = [...GIT_PROTECTED, ...GIT_REDIRECTS];
const gitSubdirs = new Set(['refs', 'objects', 'logs', 'hooks', 'info', 'worktrees']);

/** Git permits submodule names such as group/project. They need not be direct children. */
function metadataDir(path: string) {
  const parts = path.toLowerCase().split(sep);
  const tail = parts.slice(parts.lastIndexOf('.git') + 1);
  if (tail[0] === 'worktrees') return tail.length === 2;
  return tail[0] === 'modules' && tail.length > 1 && !tail.some((part) => gitSubdirs.has(part));
}

export async function gitInventory(
  roots: readonly string[],
  mode: 'before' | 'after',
  visit?: (path: string, entry: Dirent, stat?: BigIntStats) => Promise<void>,
): Promise<GitInventory> {
  const dirs = new Set<string>();
  const pointers = new Set<string>();
  const linked = new Map<string, LinkedFile>();
  await walkRoots(roots, async (path, entry) => {
    if (entry.name.toLowerCase() === '.git') {
      if (entry.isDirectory()) dirs.add(path);
      else pointers.add(path);
      // A new pointer could name unrelated data. Isolate the pointer, never its target.
      if (mode === 'before' && entry.isFile()) {
        for (const dir of gitDirsOf([dirname(path)])) if (under(dir, roots)) dirs.add(dir);
      }
    } else if (entry.isDirectory() && metadataDir(path)) {
      dirs.add(path);
    }
    let stat: BigIntStats | undefined;
    if (entry.isFile()) {
      stat = await lstat(path, { bigint: true });
      if (stat.nlink > 1n) {
        const id = `${stat.dev}:${stat.ino}`;
        const file = linked.get(id) ?? { paths: [], names: stat.nlink, changed: stat.ctimeNs };
        file.paths.push(path);
        linked.set(id, file);
      }
    }
    await visit?.(path, entry, stat);
  });
  const existing = [...pointers];
  for (const dir of dirs) {
    for (const name of protectedNames) {
      const path = join(dir, name);
      try {
        await lstat(path);
        existing.push(path);
      } catch (error) {
        if (!missing(error)) throw error;
      }
    }
  }
  // A read-only bind of one filename does not protect another hardlink to its inode.
  const aliases = [...linked.values()].flatMap(({ paths }) =>
    paths.some((path) => under(path, existing)) ? paths : [],
  );
  return { dirs: [...dirs], pointers: [...pointers], existing, aliases, linked };
}
