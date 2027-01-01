import { constants } from 'node:fs';
import { access, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { delimiter, isAbsolute, join } from 'node:path';

/**
 * A copy of the `bwrap` of the system in a folder of Koda (L09 §5.10, R5671). Ubuntu 26.04 has an
 * AppArmor profile for `/usr/bin/bwrap` that takes the capabilities away from what it starts, so
 * the helper of the library cannot run under it. A program without a profile of its own keeps the
 * one of its parent, and the installed Koda has one that allows user namespaces. Nothing is won
 * where Koda has none, so the probe tries the copy and believes only what it saw.
 *
 * It is compared with the one of the system at each probe, so an update of that one comes along.
 * `null` where there is none, or where the folder takes no file.
 */
export async function ownBwrap(deps: {
  path: string | undefined;
  folder: string;
  id: () => string;
}): Promise<string | null> {
  const system = await find(deps.path ?? '');
  if (system === null) return null;
  const own = join(deps.folder, 'bwrap');
  try {
    const wanted = await readFile(system);
    const held = await readFile(own).catch(() => null);
    if (held?.equals(wanted) && (await runs(own))) return own;
    await mkdir(deps.folder, { recursive: true, mode: 0o700 });
    const next = `${own}.${deps.id()}`;
    try {
      await writeFile(next, wanted, { flag: 'wx', mode: 0o700 });
      await rename(next, own);
    } finally {
      await rm(next, { force: true });
    }
    return own;
  } catch {
    return null;
  }
}

const runs = (path: string) =>
  access(path, constants.X_OK).then(
    () => true,
    () => false,
  );

async function find(path: string): Promise<string | null> {
  for (const folder of path.split(delimiter)) {
    const candidate = join(folder, 'bwrap');
    if (isAbsolute(folder) && (await runs(candidate))) return realpath(candidate);
  }
  return null;
}
