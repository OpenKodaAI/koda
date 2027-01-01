import { createHash } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, rmSync, utimesSync } from 'node:fs';
import { readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { realFolder, type Clock } from '../kernel';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** L02 §5.7: how long the temporary folder of a run and an unused package cache stay. */
export const RUN_TEMP_MS = DAY;
export const RUN_CACHE_MS = 14 * DAY;

/**
 * The folder for what runs keep for a while (L02 §5.1, R5646): `<OS temp>/koda-<name>/<run id>`,
 * the package caches in `cache/` and the indexes of Git checkpoints in `checkpoints/`. It is
 * outside of the data directory, because every tool and every sandbox is denied that one whole
 * (L09 §5.9), so a folder in it could be read by no command and written by none.
 */
export interface RunTemp {
  /** Exists and belongs to this account when it is answered. */
  root(): string;
  /** Where the files of a run go. `open` makes the folder. */
  of(runId: string): string;
  open(runId: string): string;
  /** The package cache of a checkout, marked as used now. */
  cache(id: string): string;
  /** Removes what no run needs any more. */
  sweep(needed: (runId: string) => boolean): Promise<void>;
  remove(): void;
}

export function createRunTemp(deps: {
  /** The temporary folder of the system. */
  temp: string;
  instanceId: () => string;
  dataDir: string;
  clock: Clock;
  uid?: number | undefined;
}): RunTemp {
  const uid = 'uid' in deps ? deps.uid : process.getuid?.();
  let made: string | undefined;

  /** The temporary folder of Linux belongs to everybody, so another account can be there first. */
  function isOurs(path: string) {
    const found = lstatSync(path, { throwIfNoEntry: false });
    if (!found?.isDirectory() || (uid !== undefined && found.uid !== uid)) return false;
    if (uid !== undefined && (found.mode & 0o077) !== 0) chmodSync(path, 0o700);
    return true;
  }
  /** Nobody can guess the name before it exists. Two copies of one data directory have two. */
  function wanted() {
    const name = createHash('sha256').update(`${deps.instanceId()}\0${realFolder(deps.dataDir)}`);
    return join(realFolder(deps.temp), `koda-${name.digest('hex').slice(0, 12)}`);
  }
  function root() {
    if (made !== undefined && isOurs(made)) return made;
    const path = wanted();
    mkdirSync(realFolder(deps.temp), { recursive: true });
    try {
      mkdirSync(path, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    made = isOurs(path) ? path : mkdtempSync(`${path}-`);
    return made;
  }
  async function old(folder: string, ms: number) {
    const names = await readdir(folder).catch(() => [] as string[]);
    for (const path of names.map((name) => join(folder, name))) {
      const at = await stat(path).then(
        ({ mtimeMs }) => mtimeMs,
        () => Infinity,
      );
      if (at < deps.clock.now() - ms) await rm(path, { recursive: true, force: true });
    }
  }
  const of = (runId: string) => join(root(), runId);

  return {
    root,
    of,
    open(runId) {
      const path = of(runId);
      mkdirSync(path, { recursive: true, mode: 0o700 });
      return path;
    },
    cache(id) {
      const path = join(root(), 'cache', id);
      mkdirSync(path, { recursive: true, mode: 0o700 });
      const now = new Date(deps.clock.now());
      utimesSync(path, now, now);
      return path;
    },
    async sweep(needed) {
      const at = root();
      for (const name of await readdir(at))
        if (name.startsWith('run_') && !needed(name))
          await rm(join(at, name), { recursive: true, force: true });
      await old(join(at, 'cache'), RUN_CACHE_MS);
      await old(join(at, 'checkpoints'), DAY);
    },
    remove() {
      rmSync(root(), { recursive: true, force: true });
    },
  };
}
