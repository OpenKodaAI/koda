import { posix } from 'node:path';
import type { ZipEntry } from '../../storage';

/** The checks on the names of a browser archive (L23 §5.1), before anything is written. */
export interface PlannedArchive {
  folders: string[];
  files: { name: string; entry: ZipEntry; executable: boolean }[];
  /** macOS only. Their targets are read and checked by `resolveLinks`. */
  links: { name: string; entry: ZipEntry }[];
}

/** The archive of a platform has about 1,500 entries and 400 MB. */
export const ARCHIVE_LIMITS = { entries: 20_000, bytes: 2 * 1024 * 1024 * 1024 } as const;
export const MAX_LINK_BYTES = 1_024;
const MAX_LINK_STEPS = 8;

const TYPE = 0o170000;
const LINK = 0o120000;
const FILE = 0o100000;
const FOLDER = 0o040000;

export class UnsafeArchive extends Error {}
const refuse = (what: string): never => {
  throw new UnsafeArchive(what);
};

/** macOS and Windows ignore case, and macOS also the form of an accent. */
const keyOf = (name: string) => name.normalize('NFC').toLowerCase();

function checkedName(raw: string): string {
  const name = raw.endsWith('/') ? raw.slice(0, -1) : raw;
  if (name === '' || name.length > 1_024 || /[\p{Cc}\\:]/u.test(name)) refuse('name');
  if (name.split('/').some((part) => part === '' || part === '.' || part === '..')) refuse('name');
  // Windows drops a dot or a space at the end, so two names would be one file.
  if (name.split('/').some((part) => /[. ]$/.test(part))) refuse('name');
  return name;
}

const parentsOf = (name: string) => {
  const parts = name.split('/').slice(0, -1);
  return parts.map((_, i) => parts.slice(0, i + 1).join('/'));
};

export function planArchive(
  entries: readonly ZipEntry[],
  options: { links: boolean; limits?: { entries: number; bytes: number } },
): PlannedArchive {
  const limits = options.limits ?? ARCHIVE_LIMITS;
  if (entries.length === 0 || entries.length > limits.entries) refuse('count');
  if (entries.reduce((sum, { size }) => sum + size, 0) > limits.bytes) refuse('size');
  const plan: PlannedArchive = { folders: [], files: [], links: [] };
  const seen = new Set<string>();
  const folders = new Map<string, string>();
  const leaves = new Set<string>();
  for (const entry of entries) {
    const name = checkedName(entry.name);
    const key = keyOf(name);
    if (seen.has(key)) refuse('duplicate');
    seen.add(key);
    const type = entry.unixMode === null ? 0 : entry.unixMode & TYPE;
    const isFolder = entry.isDirectory;
    if (type !== 0 && type !== (isFolder ? FOLDER : FILE) && !(type === LINK && !isFolder))
      refuse('type');
    if (type === LINK) {
      if (!options.links || entry.size > MAX_LINK_BYTES) refuse('link');
      plan.links.push({ name, entry });
      leaves.add(key);
    } else if (isFolder) {
      if (entry.size !== 0) refuse('type');
      folders.set(key, name);
    } else {
      plan.files.push({ name, entry, executable: ((entry.unixMode ?? 0) & 0o111) !== 0 });
      leaves.add(key);
    }
    for (const parent of parentsOf(name)) {
      const known = folders.get(keyOf(parent));
      if (known !== undefined && known !== parent) refuse('duplicate');
      folders.set(keyOf(parent), parent);
    }
  }
  // A folder of one entry that is a file or a link of another: the second would go through it.
  for (const key of folders.keys()) if (leaves.has(key)) refuse('through');
  plan.folders = [...folders.values()].sort((a, b) => a.length - b.length);
  return plan;
}

/**
 * Checks where the links of a macOS bundle lead: inside the archive, to a real entry, within eight
 * steps. `Resources -> Versions/Current/Resources` passes through the link `Current`, so each part
 * of a target is followed as the system would do it.
 */
export function resolveLinks(
  plan: Pick<PlannedArchive, 'folders' | 'files'>,
  links: ReadonlyMap<string, string>,
): void {
  const real = new Set([...plan.folders, ...plan.files.map(({ name }) => name)]);
  for (const [name, target] of links) {
    if (target === '' || Buffer.byteLength(target) > MAX_LINK_BYTES || /[\0\\]/.test(target))
      refuse('link');
    if (posix.isAbsolute(target)) refuse('link');
    const lexical = posix.join(posix.dirname(name), target);
    if (lexical === '..' || lexical.startsWith('../')) refuse('link');
    follow(name, links, real);
  }
}

function follow(name: string, links: ReadonlyMap<string, string>, real: ReadonlySet<string>) {
  let at: string[] = [];
  let left = name.split('/');
  let steps = 0;
  for (let part = left.shift(); part !== undefined; part = left.shift()) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (at.length === 0) refuse('link');
      at = at.slice(0, -1);
      continue;
    }
    const here = [...at, part].join('/');
    const target = links.get(here);
    if (target !== undefined) {
      steps += 1;
      if (steps > MAX_LINK_STEPS) refuse('link');
      left = [...target.split('/'), ...left];
    } else {
      if (!real.has(here)) refuse('link');
      at = [...at, part];
    }
  }
  if (at.length === 0) refuse('link');
}
