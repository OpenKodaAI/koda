import { createHash } from 'node:crypto';
import { lstatSync, type BigIntStats, type Stats } from 'node:fs';
import { dirname, sep } from 'node:path';
import { lstat, realpath } from 'node:fs/promises';
import { fingerprintOf } from '../workspace';
import { gitInventory } from './git-inventory';
import { INSTRUCTION_PATHS } from './profile';
import { fileStamp, under, withVerified } from './scan';

const rules = [...INSTRUCTION_PATHS, 'SKILL.md', 'skills'].map(
  (name) => '/' + name.toLowerCase() + '/',
);

export function isInstruction(path: string, roots: readonly string[]) {
  return roots.some((root) => {
    if (!under(path, [root])) return false;
    const normalized = path.slice(root.length).replaceAll(sep, '/').toLowerCase() + '/';
    return rules.some((rule) => normalized.includes(rule));
  });
}

function digest(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

export function pathKey(path: string, platform: NodeJS.Platform) {
  return digest(platform === 'darwin' ? path.normalize('NFC').toLowerCase() : path);
}

export function fileIdentity(stat: BigIntStats) {
  return digest([stat.dev, stat.ino, stat.birthtimeMs].join(':'));
}

/**
 * Regular Stats round. Two files that were made one after the other share a number over 2^53, as
 * Windows gives them, and the last ten thousandth of a millisecond counts as the next one (R5416).
 * Null: the path is another file by now.
 */
export function exactStat(path: string, stat: Stats): BigIntStats | null {
  const now = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  const same =
    now !== undefined &&
    Number(now.dev) === stat.dev &&
    Number(now.ino) === stat.ino &&
    Math.abs(Number(now.birthtimeMs) - stat.birthtimeMs) <= 1;
  return same ? now : null;
}

export interface Instruction {
  key: string;
  identity: string;
  fingerprint: string;
}

async function instruction(
  key: string,
  path: string,
  roots: readonly string[],
  linkedDirectories: Set<string>,
): Promise<Instruction> {
  const actual = await realpath(path).catch(() => null);
  const target = actual && under(actual, roots) ? await lstat(actual) : null;
  if (actual && target?.isDirectory()) linkedDirectories.add(actual);
  if (actual && target?.isFile()) {
    return withVerified(actual, false, async (fh) => ({
      key,
      identity: fileIdentity(await fh.stat({ bigint: true })),
      fingerprint: await fingerprintOf(fh),
    }));
  }
  // Never open a device, a dangling link or an external target to fingerprint an instruction.
  return { key, identity: fileIdentity(await lstat(path, { bigint: true })), fingerprint: '' };
}

/** Share the complete Git walk with file provenance. Only instruction contents need hashing. */
export async function inventory(
  roots: readonly string[],
  mode: 'before' | 'after',
  platform: NodeJS.Platform,
  cache?: string | null,
) {
  const stamps = new Map<string, string>();
  const names = new Map<string, string>();
  const instructions = new Map<string, Instruction>();
  const linkedDirectories = new Set<string>();
  const git = await gitInventory(roots, mode, async (path, entry, stat) => {
    if (entry.isDirectory()) return;
    const key = pathKey(path, platform);
    if (stat?.isFile() && !(cache && under(path, [cache]))) {
      stamps.set(key, fileStamp(stat));
      names.set(key, path);
    }
    if (isInstruction(path, roots)) {
      instructions.set(key, await instruction(key, path, roots, linkedDirectories));
    }
  });
  // Directory links must not trigger a second traversal. Match the real children already
  // discovered by the no-follow walk, never anything outside these roots.
  if (linkedDirectories.size) {
    for (const [key, path] of names) {
      if (instructions.has(key)) continue;
      for (let dir = dirname(path); dir !== dirname(dir); dir = dirname(dir)) {
        if (!linkedDirectories.has(dir)) continue;
        instructions.set(key, await instruction(key, path, roots, linkedDirectories));
        break;
      }
    }
  }
  return { git, stamps, names, instructions };
}
