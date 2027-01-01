import { constants, type Stats } from 'node:fs';
import { link, lstat, open, rename, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { KodaError } from '../kernel';
import { fingerprintOf } from '../workspace';
import type { ArtifactDeps, ArtifactFile } from './ports';
import { forbidden, isMissing, recheck, sameFile, withFile } from './paths';
import type { Row } from './rows';
import { checkStagedOffice } from './office';

export interface Existing {
  stat: Stats;
  hash: string;
}
export async function existing(
  deps: ArtifactDeps,
  root: string,
  path: string,
): Promise<Existing | undefined> {
  try {
    return await withFile(deps, root, path, async (file) => {
      const hash = await fingerprintOf(file.fh);
      await recheck(deps, file, hash);
      return { stat: file.stat, hash };
    });
  } catch (error) {
    if (isMissing(error)) return undefined;
    return forbidden();
  }
}

export function stream(file: ArtifactFile) {
  return file.fh.createReadStream({
    autoClose: false,
    start: 0,
    end: Math.max(file.stat.size - 1, 0),
  });
}

async function stageBytes(path: string, source: Uint8Array | ArtifactFile) {
  const handle = await open(
    path,
    constants.O_EXCL | constants.O_CREAT | constants.O_WRONLY | constants.O_NOFOLLOW,
    0o600,
  );
  const opened = await handle.stat();
  try {
    await handle.writeFile('fh' in source ? stream(source) : source);
    await handle.sync();
    return await handle.stat();
  } catch (error) {
    await handle.close();
    await removeMatching(path, opened);
    throw error;
  } finally {
    await handle.close();
  }
}

function nameCollision(error: unknown) {
  return error instanceof Error && 'code' in error && error.code === 'EEXIST';
}
export async function atomicWrite(
  deps: ArtifactDeps,
  root: string,
  path: string,
  source: Uint8Array | ArtifactFile,
  replace?: Existing,
  conflict: 'artifact.restore_conflict' | 'artifact.name_taken' = 'artifact.restore_conflict',
) {
  return deps.files.withDirectory(root, dirname(path), 'write', async (parent, check) => {
    if (parent.real !== dirname(path)) forbidden();
    const temp = join(parent.ref, '.artifact-' + deps.ids.ulid() + '.tmp');
    const destination = join(parent.ref, basename(path));
    let staged: Stats | undefined;
    try {
      await check();
      staged = await stageBytes(temp, source);
      if ('fh' in source) await recheck(deps, source);
      await checkStagedOffice(deps, temp, path, staged);
      if (replace) {
        const current = await existing(deps, root, path);
        if (!current || current.hash !== replace.hash || !sameFile(replace.stat, current.stat))
          throw new KodaError(conflict);
      }
      await check();
      if (!sameFile(staged, await lstat(temp))) forbidden();
      if (replace) await rename(temp, destination);
      else await link(temp, destination);
    } catch (error) {
      if (nameCollision(error)) throw new KodaError(conflict);
      throw error;
    } finally {
      if (staged) await removeMatching(temp, staged);
    }
  });
}

async function removeMatching(path: string, before: Stats) {
  const after = await lstat(path).catch(() => null);
  if (after && after.ino === before.ino && after.dev === before.dev) await unlink(path);
}

export async function removeFile(
  deps: ArtifactDeps,
  root: string,
  path: string,
  expected: Existing,
) {
  await deps.files.withDirectory(root, dirname(path), 'write', async (dir, check) => {
    if (dir.real !== dirname(path)) forbidden();
    const target = join(dir.ref, basename(path));
    await check();
    if (!sameFile(expected.stat, await lstat(target))) forbidden();
    await unlink(target);
  });
}

export async function renameFile(
  deps: ArtifactDeps,
  root: string,
  row: Row,
  target: string,
  expected: Existing,
) {
  await deps.files.withDirectory(root, dirname(row.path), 'write', async (dir, check) => {
    if (dir.real !== dirname(row.path) || dirname(target) !== dir.real) forbidden();
    const source = join(dir.ref, basename(row.path));
    const destination = join(dir.ref, basename(target));
    await check();
    if (!sameFile(expected.stat, await lstat(source))) forbidden();
    try {
      await link(source, destination);
    } catch (error) {
      if (nameCollision(error)) throw new KodaError('artifact.name_taken');
      throw error;
    }
    try {
      await check();
      const current = await lstat(source);
      if (
        current.ino !== expected.stat.ino ||
        current.dev !== expected.stat.dev ||
        current.nlink !== 2
      )
        forbidden();
      await unlink(source);
    } catch (error) {
      await removeMatching(destination, expected.stat);
      throw error;
    }
  });
}
