import { promises as fsp } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import * as z from 'zod';
import { KodaError } from '../../kernel';
import { assertInScope } from '../guard';
import { mkdirVerified, readFileVerified, writeAtomic, type WriteEnv } from './fs-ops';
import {
  errno,
  fsFailure,
  lstatOrNull,
  realpathDeep,
  recheckDir,
  scopeRace,
  withDir,
  type FsEnv,
} from './verified';

/** Moves, copies, links and trash of `LocalWorkspace` (L08 §5.7; L09 §5.9 steps 4–6). */

export interface TrashEnv extends WriteEnv {
  /** `<data dir>/trash` (L02 §5.1); outside every scope root, written by the Core only. */
  trashDir: string;
  now(): number;
}

const META = '.koda-trash.json';
/** Deleted artifacts of a Core without an app lie beside the runs, for 30 days (L14 §5.10). */
const NOT_OF_RUNS = 'artifacts';
const MetaSchema = z.object({ original: z.string(), trashedAt: z.number().int() });

function parseMeta(text: string): number | null {
  try {
    const parsed = MetaSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data.trashedAt : null;
  } catch {
    return null;
  }
}

function exists(path: string): KodaError {
  return new KodaError('tool.invalid_input', {
    params: { reason: 'exists' },
    detail: basename(path),
  });
}

export async function moveVerified(
  env: WriteEnv,
  from: string,
  to: string,
  overwrite: boolean,
): Promise<void> {
  await withDir(env, dirname(from), 'write', async (src) => {
    assertInScope(env.guard, join(src.real, basename(from)), 'write');
    const srcPath = join(src.ref, basename(from));
    if (!(await lstatOrNull(srcPath))) throw fsFailure({ code: 'ENOENT' }, from);
    await withDir(env, dirname(to), 'write', async (dst) => {
      assertInScope(env.guard, join(dst.real, basename(to)), 'write');
      const dstPath = join(dst.ref, basename(to));
      if (!overwrite && (await lstatOrNull(dstPath))) throw exists(to);
      await recheckDir(env, src, 'write');
      await recheckDir(env, dst, 'write');
      try {
        await fsp.rename(srcPath, dstPath);
      } catch (error) {
        throw fsFailure(error, to);
      }
    });
  });
}

/** Counts the entries below `path` with `lstat` only (step 6). */
export async function countEntries(path: string): Promise<number> {
  const st = await lstatOrNull(path);
  if (!st) return 0;
  if (!st.isDirectory()) return 1;
  let total = 1;
  for (const name of await fsp.readdir(path)) total += await countEntries(join(path, name));
  return total;
}

/** Count physical file bytes, independent of the listing filter, without opening file contents. */
export async function measureTreeVerified(env: WriteEnv, path: string, signal: AbortSignal) {
  const check = () => {
    if (signal.aborted) throw new KodaError('rpc.cancelled');
  };
  async function visit(path: string): Promise<number> {
    check();
    return withDir(env, path, 'write', async (dir) => {
      let total = 0;
      const entries = await fsp.opendir(dir.ref);
      for await (const entry of entries) {
        check();
        const child = join(dir.ref, entry.name);
        const stat = await lstatOrNull(child);
        if (!stat) throw scopeRace(dir.real);
        if (stat.isFile()) total += stat.size;
        else if (stat.isDirectory()) total += await visit(child);
      }
      check();
      await recheckDir(env, dir, 'write');
      if ((await dir.fh.stat()).ctimeMs !== dir.stat.ctimeMs) throw scopeRace(dir.real);
      return total;
    });
  }
  return visit(path);
}

export async function copyVerified(
  env: WriteEnv,
  from: string,
  to: string,
  opts: { recursive: boolean; overwrite: boolean },
): Promise<void> {
  const st = await lstatOrNull(from);
  if (!st) throw fsFailure({ code: 'ENOENT' }, from);
  assertInScope(env.guard, await realpathDeep(dirname(from)), 'read');
  if (!opts.overwrite && (await lstatOrNull(to))) throw exists(to);
  if (st.isSymbolicLink()) {
    const target = await fsp.readlink(from);
    await symlinkVerified(env, target, to);
    return;
  }
  if (st.isDirectory()) {
    if (!opts.recursive) throw fsFailure({ code: 'EISDIR' }, from);
    await mkdirVerified(env, to);
    for (const name of await fsp.readdir(from)) {
      await copyVerified(env, join(from, name), join(to, name), opts);
    }
    return;
  }
  const { bytes, stat } = await readFileVerified(env, from);
  await writeAtomic(env, to, bytes, { mode: stat.mode & 0o777 });
}

export function readNamesVerified(env: FsEnv, path: string) {
  return withDir(env, path, 'read', (dir) => fsp.readdir(dir.ref));
}

export function readLinkVerified(env: FsEnv, path: string) {
  return withDir(env, dirname(path), 'read', async (dir) => {
    assertInScope(env.guard, join(dir.real, basename(path)), 'read');
    try {
      return await fsp.readlink(join(dir.ref, basename(path)));
    } catch (error) {
      throw fsFailure(error, path);
    }
  });
}

/** A link whose resolved target stays inside the write scope. */
export async function symlinkVerified(env: WriteEnv, target: string, linkPath: string) {
  const resolved = await realpathDeep(resolve(dirname(linkPath), target));
  assertInScope(env.guard, resolved, 'write');
  await withDir(env, dirname(linkPath), 'write', async (dir) => {
    assertInScope(env.guard, join(dir.real, basename(linkPath)), 'write');
    try {
      await fsp.symlink(target, join(dir.ref, basename(linkPath)));
    } catch (error) {
      throw fsFailure(error, linkPath);
    }
  });
}

/** Moves `path` into `<trash>/<runId>/<entry>/` with a metadata file (L08 AC 9). */
export async function moveToTrashVerified(
  env: TrashEnv,
  path: string,
  runId: string,
): Promise<{ trashPath: string; count: number }> {
  const entry = join(
    env.trashDir,
    runId.replace(/[^A-Za-z0-9_-]/g, '_'),
    `${env.now()}-${env.token()}`,
  );
  await fsp.mkdir(entry, { recursive: true, mode: 0o700 });
  const trashPath = join(entry, basename(path));
  let count = 0;
  await withDir(env, dirname(path), 'write', async (src) => {
    assertInScope(env.guard, join(src.real, basename(path)), 'write');
    const srcPath = join(src.ref, basename(path));
    count = await countEntries(srcPath);
    if (count === 0) throw fsFailure({ code: 'ENOENT' }, path);
    await fsp.writeFile(
      join(entry, META),
      JSON.stringify({ original: join(src.real, basename(path)), trashedAt: env.now() }),
    );
    await recheckDir(env, src, 'write');
    try {
      await fsp.rename(srcPath, trashPath);
    } catch (error) {
      if (errno(error) !== 'EXDEV') throw fsFailure(error, path);
      await fsp.cp(srcPath, trashPath, { recursive: true, verbatimSymlinks: true });
      await fsp.rm(srcPath, { recursive: true, force: true });
    }
  });
  return { trashPath, count };
}

/** Deletes trash entries older than the retention (boot and once a day; L08 §5.7). */
export async function purgeTrash(trashDir: string, now: number, retentionDays: number) {
  const cutoff = now - retentionDays * 86_400_000;
  let removed = 0;
  let runs: string[];
  try {
    runs = await fsp.readdir(trashDir);
  } catch {
    return 0;
  }
  for (const run of runs) {
    if (run === NOT_OF_RUNS) continue;
    const runDir = join(trashDir, run);
    for (const entry of await fsp.readdir(runDir).catch(() => [] as string[])) {
      const dir = join(runDir, entry);
      const meta = await fsp.readFile(join(dir, META), 'utf8').catch(() => null);
      const at = meta === null ? null : parseMeta(meta);
      if (at !== null && at >= cutoff) continue;
      await fsp.rm(dir, { recursive: true, force: true });
      removed += 1;
    }
    if ((await fsp.readdir(runDir).catch(() => [])).length === 0)
      await fsp.rmdir(runDir).catch(() => undefined);
  }
  return removed;
}
