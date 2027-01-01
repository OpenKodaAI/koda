/**
 * Takes the programs and libraries of other systems out of a packed app and proves the result
 * (L29 §5.1, §10 AC 4). Packages from npm bring the files of every system along, and one that
 * nobody can load is only weight and one more file to sign.
 */
import {
  closeSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  rmSync,
  statSync,
} from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import * as z from 'zod';
import { binaryOf, describe, newerThan, readBinary, runsOn, type Target } from './binaries.ts';

/** Ubuntu 22.04, the oldest Linux for the app (L29 §5.1). The terminal module needs its C library. */
const OLDEST_LINUX = { GLIBC: [2, 35], GLIBCXX: [3, 4, 30], CXXABI: [1, 3, 13] } as const;

export interface PackedFile {
  path: string;
  size: number;
}

export function filesUnder(root: string): PackedFile[] {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => {
      const file = join(entry.parentPath, entry.name);
      return { path: relative(root, file).split(sep).join('/'), size: statSync(file).size };
    });
}

/** Deletes what the target cannot run, and the folders that are empty then. */
export function prune(unpacked: string, target: Target): string[] {
  const foreign = filesUnder(unpacked).filter(({ path }) => {
    const binary = readBinary(join(unpacked, path));
    return binary !== undefined && !runsOn(binary, target);
  });
  for (const { path } of foreign) {
    rmSync(join(unpacked, path));
    for (let dir = dirname(join(unpacked, path)); dir !== unpacked; dir = dirname(dir)) {
      if (readdirSync(dir).length > 0) break;
      rmSync(dir, { recursive: true });
    }
  }
  return foreign.map(({ path }) => path);
}

export interface Layout {
  /** The folder of the app: `linux-unpacked`, `win-unpacked` or `Koda.app`. */
  app: string;
  /** The resources of Electron in it, with `app.asar`. */
  resources: string;
}

/** What is wrong with the programs and libraries of a packed app. Empty is right. */
export function binaryProblems({ app, resources }: Layout, target: Target): string[] {
  const inside = relative(app, resources).split(sep).join('/') + '/';
  const loose = ['app.asar.unpacked/', 'resources/helpers/', 'resources/addons/'].map(
    (dir) => inside + dir,
  );
  const hosts = inside + 'resources/host-helpers/';
  const problems: string[] = [];
  for (const { path } of filesUnder(app)) {
    const binary = readBinary(join(app, path));
    if (!binary) continue;
    // The helpers of other systems are cargo: they run on a host and never here.
    if (path.startsWith(hosts)) continue;
    if (!runsOn(binary, target)) problems.push(`${path}: built for ${describe(binary)}`);
    if (binary.platform === 'linux')
      for (const version of newerThan(OLDEST_LINUX, readFileSync(join(app, path))))
        problems.push(`${path}: asks for ${version}`);
    if (path.startsWith(inside) && !loose.some((dir) => path.startsWith(dir)))
      problems.push(`${path}: outside app.asar.unpacked and the helpers`);
  }
  for (const path of binariesInArchive(join(resources, 'app.asar')))
    problems.push(`app.asar/${path}: packed, so the system cannot load it`);
  return problems;
}

interface Entry {
  files?: Record<string, Entry> | undefined;
  offset?: string | undefined;
  size?: number | undefined;
  unpacked?: boolean | undefined;
}
const Entry: z.ZodType<Entry> = z.object({
  files: z.lazy(() => z.record(z.string(), Entry)).optional(),
  offset: z.string().regex(/^\d+$/).optional(),
  size: z.int().min(0).optional(),
  unpacked: z.boolean().optional(),
});

export function binariesInArchive(archive: string): string[] {
  const fd = openSync(archive, 'r');
  try {
    const sizes = Buffer.alloc(16);
    readSync(fd, sizes, 0, 16, 0);
    const header = Buffer.alloc(sizes.readUInt32LE(12));
    readSync(fd, header, 0, header.length, 16);
    const start = 8 + sizes.readUInt32LE(4);
    const found: string[] = [];
    const visit = (entry: Entry, path: string): void => {
      for (const [name, child] of Object.entries(entry.files ?? {}))
        visit(child, `${path}/${name}`);
      if (entry.offset === undefined || !entry.size || entry.unpacked) return;
      const data = Buffer.alloc(Math.min(entry.size, 65_536));
      readSync(fd, data, 0, data.length, start + Number(entry.offset));
      if (binaryOf(data)) found.push(path.slice(1));
    };
    visit(Entry.parse(JSON.parse(header.toString('utf8'))), '');
    return found;
  } finally {
    closeSync(fd);
  }
}

export const largest = (files: readonly PackedFile[], count: number): PackedFile[] =>
  [...files].sort((a, b) => b.size - a.size).slice(0, count);

/** The JSON of one file, for the scripts that look at a packed app. */
export const readJson = (file: string): unknown => JSON.parse(readFileSync(file, 'utf8'));
