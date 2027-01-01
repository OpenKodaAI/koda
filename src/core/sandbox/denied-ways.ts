import { lstatSync, readlinkSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readlink, rename, symlink } from 'node:fs/promises';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { missing, under, withVerified } from './scan';

/**
 * The links on the way to denied paths (L09 §5.9, R5346). The library holds the folders above a
 * denied path, and it can hold no link: a command that takes one away would hide from the next one
 * where the path really is. Such a link is put back.
 */

export interface HeldLinks {
  roots: readonly string[];
  /** Where each one leads, by its path. */
  links: ReadonlyMap<string, string>;
}

export interface DeniedWays extends HeldLinks {
  /** Where the entries lead when each link is as the other commands found it. */
  places: ReadonlySet<string>;
}

/** The system follows no more than this. */
const MOST_LINKS = 40;
/** So many ways to one list are the work of a command that makes links. */
const MOST_WAYS = 10_000;
/** Another command can be faster each time. */
const TRIES = 5;

function targetOf(path: string): string | null | undefined {
  try {
    return lstatSync(path).isSymbolicLink() ? readlinkSync(path) : null;
  } catch {
    return undefined;
  }
}

/**
 * `others` are the links of the commands that run now. One of them can have a link away at this
 * moment, so what they found counts too, and this command holds the same link: it can be the last one
 * that ends (R5440).
 */
export function linksOnTheWay(
  entries: readonly string[],
  roots: readonly string[],
  others: Iterable<HeldLinks> = [],
): DeniedWays {
  const links = new Map<string, string>();
  const places = new Set<string>();
  const onDisk = new Map<string, ReturnType<typeof targetOf>>();
  const known = new Map<string, Set<string>>();
  for (const { links: held } of others)
    for (const [path, target] of held)
      known.set(path, (known.get(path) ?? new Set<string>()).add(target));

  /** What follows a link is told from where it leads, one name after another. */
  const follow = (at: string, target: string, rest: readonly string[]) =>
    [target.startsWith(sep) ? '' : at, target, ...rest].join(sep);

  /** One way to where an entry leads. `other` gets the ways that leave it. */
  function walk(path: string, other: ((way: string) => void) | null): void {
    let at: string = sep;
    let rest = path.split(sep);
    for (let followed = 0; rest.length > 0;) {
      const [name = ''] = rest;
      rest = rest.slice(1);
      if (name === '' || name === '.') continue;
      const next = join(at, name);
      if (!onDisk.has(next)) onDisk.set(next, targetOf(next));
      const now = onDisk.get(next);
      const told = [...(known.get(next) ?? [])];
      const target = (other && told[0]) ?? now;
      // The first command knows what was there before all of them.
      const holds = told[0] ?? now;
      if (typeof holds === 'string' && under(next, roots)) links.set(next, holds);
      if (other && told.length > 0)
        for (const way of new Set([...told, ...(typeof now === 'string' ? [now] : [])]))
          if (way !== target) other(follow(at, way, rest));
      if (typeof target !== 'string') {
        at = next;
        if (target === null) continue;
        at = join(at, ...rest);
        break;
      }
      followed += 1;
      // It leads around in a circle, so nobody reads anything there.
      if (followed > MOST_LINKS) return;
      rest = follow(at, target, rest).split(sep);
      at = sep;
    }
    if (other) places.add(at);
  }

  const paths = [...new Set(entries)].map((entry) => resolve(entry));
  for (const path of paths) walk(path, null);
  if (known.size > 0) {
    const ways = new Set(paths);
    // A set gives what is added while it is read, too.
    for (const way of ways) {
      if (ways.size > MOST_WAYS) throw new Error('too many ways to the denied paths');
      walk(way, (found) => ways.add(found));
    }
  }
  return { roots, links, places };
}

/** What a command left in the place of something is kept beside it. */
async function putAside(ref: string, name: string) {
  const beside = await mkdtemp(join(ref, '.koda-quarantine-'));
  await rename(join(ref, name), join(beside, 'metadata'));
}

const kindOf = (path: string) =>
  lstat(path).catch((error: unknown) => {
    if (!missing(error)) throw error;
  });

/** Makes a folder below a root again. Each step is taken inside the folder that was checked. */
async function folder(path: string, roots: readonly string[]): Promise<void> {
  if (roots.includes(path) || !under(path, roots)) return;
  await folder(dirname(path), roots);
  await withVerified(dirname(path), true, async (_fh, ref) => {
    const stat = await kindOf(join(ref, basename(path)));
    if (stat?.isDirectory()) return;
    if (stat) await putAside(ref, basename(path));
    await mkdir(join(ref, basename(path)));
  });
}

/** Says whether all of them are back. A command that runs can take one away again and again. */
export async function putBack({ links, roots }: HeldLinks): Promise<boolean> {
  let all = true;
  for (const [path, target] of links) {
    let back = false;
    for (let n = 0; !back && n < TRIES; n += 1) back = await makeAgain(path, target, roots);
    all &&= back;
  }
  return all;
}

async function makeAgain(path: string, target: string, roots: readonly string[]) {
  if ((await readlink(path).catch(() => null)) === target) return true;
  try {
    await folder(dirname(path), roots);
    await withVerified(dirname(path), true, async (_fh, ref) => {
      if (await kindOf(join(ref, basename(path)))) await putAside(ref, basename(path));
      await symlink(target, join(ref, basename(path)));
    });
    return true;
  } catch (error) {
    const { code } = error as { code?: unknown };
    // Something new is in its place already.
    if (code === 'EEXIST') return false;
    // A command can close its own folder.
    if (code === 'EACCES' && (await opened(dirname(path)))) return false;
    if (!missing(error)) throw error;
    // The whole folder of the command is gone, or only what was to be put aside.
    return (await kindOf(dirname(path))) === undefined;
  }
}

/** Whether it was closed for its owner and is not any more. */
const opened = (path: string) =>
  withVerified(path, true, async (fh) => {
    const { mode } = await fh.stat();
    if ((mode & 0o700) === 0o700) return false;
    await fh.chmod(mode | 0o700);
    return true;
  });
