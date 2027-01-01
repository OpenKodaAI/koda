import { createHash, type Hash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, opendir, readlink } from 'node:fs/promises';
import { KodaError } from '../kernel';
import type { RandomBytes } from './crypto';
import type { PathApi } from './folder-paths';

/**
 * The project config a trust dialog shows (L03 §5.13) and `config_hash`, the sha256 of what it
 * holds. Read within limits and without following links (review M1 #14): a link is listed and its
 * target text hashed, never read; a file or folder past the limits makes the hash unique to this
 * trust (a random nonce), so it never matches again and the next check re-prompts ("changed").
 */

export const PROJECT_CONFIG_ENTRIES = [
  'AGENTS.md',
  'CLAUDE.md',
  '.mcp.json',
  '.agents/skills/',
  '.claude/skills/',
  '.koda/',
] as const;

export const CONFIG_LIMITS = {
  perFileBytes: 1024 * 1024,
  totalBytes: 16 * 1024 * 1024,
  files: 2_000,
} as const;

const NO_FOLLOW = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

interface Budget {
  bytes: number;
  files: number;
  over: boolean;
  entries: number;
}

/** Hashes a regular file's bytes, at most up to the limits; past them marks the budget over. */
async function hashFile(hash: Hash, path: string, budget: Budget): Promise<void> {
  budget.files += 1;
  const limit = Math.min(CONFIG_LIMITS.perFileBytes, CONFIG_LIMITS.totalBytes - budget.bytes);
  if (budget.files > CONFIG_LIMITS.files || limit <= 0) {
    budget.over = true;
    return;
  }
  const handle = await open(path, NO_FOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new KodaError('folder.forbidden');
    // File bytes may themselves contain the delimiters and names of other entries.
    const content = createHash('sha256');
    const chunk = Buffer.alloc(64 * 1024);
    let read = 0;
    for (;;) {
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
      if (bytesRead === 0) break;
      read += bytesRead;
      if (read > limit) {
        budget.over = true;
        break;
      }
      content.update(chunk.subarray(0, bytesRead));
    }
    hash.update(`file\0${stat.size}\0`).update(content.digest());
    budget.bytes += Math.min(read, limit);
  } finally {
    await handle.close();
  }
}

async function hashLink(hash: Hash, path: string): Promise<void> {
  hash.update(`link\0${await readlink(path)}\0`);
}

/** Relative names under `dir`, sorted, links not followed (listed as links). */
async function listTree(dir: string, api: PathApi, budget: Budget): Promise<string[]> {
  const out: string[] = [];
  const walk = async (current: string, prefix: string): Promise<void> => {
    if (budget.over) return;
    for await (const entry of await opendir(current)) {
      if (
        ++budget.entries > 2 * CONFIG_LIMITS.files ||
        out.length + budget.files >= CONFIG_LIMITS.files
      ) {
        budget.over = true;
        return;
      }
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(api.join(current, entry.name), rel);
      else if (entry.isFile() || entry.isSymbolicLink()) out.push(rel);
    }
  };
  await walk(dir, '');
  return out.sort();
}

/** A directory slash would make lstat dereference a link, as would a linked parent. */
async function locate(folder: string, entry: string, api: PathApi) {
  let full = folder;
  for (const part of entry.replace(/\/$/, '').split('/')) {
    full = api.join(full, part);
    const stat = await lstat(full).catch((error: unknown) => {
      if (
        error instanceof Error &&
        'code' in error &&
        (error.code === 'ENOENT' || error.code === 'ENOTDIR')
      )
        return undefined;
      throw new KodaError('folder.forbidden');
    });
    if (!stat) return undefined;
    if (stat.isSymbolicLink()) return { full, kind: 'link' } as const;
    if (!stat.isDirectory()) {
      return stat.isFile() && !entry.endsWith('/') ? ({ full, kind: 'file' } as const) : undefined;
    }
  }
  return entry.endsWith('/') ? ({ full, kind: 'directory' } as const) : undefined;
}

/** Which of them a folder has, for the question about its trust. Nothing in them is read. */
export async function configFilesOf(folder: string, api: PathApi): Promise<string[]> {
  const found: string[] = [];
  for (const entry of PROJECT_CONFIG_ENTRIES)
    if (await locate(folder, entry, api)) found.push(entry);
  return found;
}

export async function projectConfig(folder: string, api: PathApi, random: RandomBytes) {
  const hash = createHash('sha256');
  const configFiles: string[] = [];
  const budget: Budget = { bytes: 0, files: 0, entries: 0, over: false };
  for (const entry of PROJECT_CONFIG_ENTRIES) {
    const location = await locate(folder, entry, api);
    if (!location) continue;
    const { full, kind } = location;
    configFiles.push(entry);
    hash.update(`${entry}\0${kind}\0`);
    if (kind === 'link') {
      hash.update(`${api.relative(folder, full)}\0`);
      await hashLink(hash, full);
    } else if (kind === 'file') {
      await hashFile(hash, full, budget);
    } else {
      for (const file of await listTree(full, api, budget)) {
        const path = api.join(full, file);
        hash.update(`${file}\0`);
        const stat = await lstat(path);
        if (stat.isSymbolicLink()) await hashLink(hash, path);
        else if (stat.isFile()) await hashFile(hash, path, budget);
        else throw new KodaError('folder.forbidden');
      }
    }
    hash.update('\0');
  }
  if (configFiles.length === 0) return { configFiles, configHash: null, reviewHash: null };
  // Compare only the bounded inventory during consent. A partial snapshot
  // can never serve as proof that the uninspected content is still current.
  if (budget.over) hash.update('over-limit\0');
  const reviewHash = hash.copy().digest('hex');
  const configHash = budget.over ? hash.update(random(16)).digest('hex') : reviewHash;
  return { configFiles, configHash, reviewHash };
}
