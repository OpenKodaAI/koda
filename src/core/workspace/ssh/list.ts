import type { HostEntry, HostFiles } from '../../hosts';
import { NO_IGNORE, parseGitignore, type IgnoreMatcher, type IgnoreTree } from '../local/gitignore';
import { pageOf, WALK_CAP, type ListOpts } from '../local/list';
import type { DirEntry, DirPage } from '../ports';
import { readFile } from './file-ops';
import { folderAt, hostFailure, locate, missing, rulesOf, type HostFilesEnv } from './paths';

/** Folders of a host (L08 §5.7). A listing names links and never follows them. */

/** Folders asked for at the same time. Each one is a few requests on the same channel. */
const AT_ONCE = 16;

export async function ignoreRules(env: HostFilesEnv, folder: string): Promise<IgnoreMatcher> {
  const file = await readFile(env, rulesOf(folder).join(folder, '.gitignore')).catch(() => null);
  return file ? parseGitignore(Buffer.from(file.bytes).toString('utf8')) : NO_IGNORE;
}

type Visited = string[] | undefined;
/** Gives `visit` each folder below `base` with what is in it, level by level and in order. */
export async function eachFolder(
  files: HostFiles,
  base: string,
  options: {
    depth: number;
    signal?: AbortSignal;
    /** Gives the folders to look into next, and nothing to stop. */
    visit(folder: string, entries: HostEntry[]): Visited | Promise<Visited>;
    /** What to do with a folder that cannot be read. Without it, the walk fails. */
    unreadable?(folder: string): void;
  },
): Promise<void> {
  const { visit, unreadable, signal } = options;
  let level = [''];
  for (let depth = 1; depth <= options.depth && level.length > 0; depth += 1) {
    const next: string[] = [];
    for (let at = 0; at < level.length; at += AT_ONCE) {
      signal?.throwIfAborted();
      const group = level.slice(at, at + AT_ONCE);
      const lists = await Promise.all(
        group.map((folder) =>
          files.list(rulesOf(base).join(base, folder)).catch((error: unknown) => {
            const failure = hostFailure(error, folder);
            if (!unreadable || failure.code === 'host.offline') throw failure;
            unreadable(folder);
            return [];
          }),
        ),
      );
      for (const [index, folder] of group.entries()) {
        const entries = (lists[index] ?? []).sort((a, b) => (a.name < b.name ? -1 : 1));
        const more = await visit(folder, entries);
        if (!more) return;
        for (const name of more) next.push(folder === '' ? name : `${folder}/${name}`);
      }
    }
    level = next;
  }
}

/** What is below a folder that was checked, as `LocalWorkspace` lists it. */
export async function walk(
  files: HostFiles,
  base: string,
  opts: {
    depth: number;
    hidden: boolean;
    ignore: IgnoreMatcher | IgnoreTree;
    cap: number;
    signal?: AbortSignal | undefined;
  },
): Promise<{ entries: DirEntry[]; capped: boolean }> {
  const found: DirEntry[] = [];
  let capped = false;
  await eachFolder(files, base, {
    depth: opts.depth,
    ...(opts.signal ? { signal: opts.signal } : {}),
    unreadable: () => undefined,
    async visit(folder, entries) {
      const { ignore } = opts;
      if ('without' in ignore && !entries.some(({ name }) => name === '.gitignore'))
        ignore.without(folder);
      const next: string[] = [];
      for (const { name, kind, size, mtimeMs } of entries) {
        if (!opts.hidden && name.startsWith('.')) continue;
        const path = folder === '' ? name : `${folder}/${name}`;
        if (await ignore.ignored(path, kind === 'dir')) continue;
        found.push({ name: path, kind, size, mtimeMs });
        if (found.length >= opts.cap) {
          capped = true;
          return undefined;
        }
        if (kind === 'dir' && name !== '.git') next.push(name);
      }
      return next;
    },
  });
  return { entries: found, capped };
}

export async function listFolder(
  env: HostFilesEnv,
  path: string,
  opts: ListOpts,
): Promise<DirPage> {
  const { files } = await env.driver();
  const folder = await folderAt(env, files, path, 'read');
  const { entries, capped } = await walk(files, folder, {
    depth: Math.min(5, Math.max(1, opts.depth)),
    hidden: opts.hidden,
    ignore: await ignoreRules(env, folder),
    cap: WALK_CAP,
  });
  return pageOf(entries, capped, opts);
}

export async function namesOf(env: HostFilesEnv, path: string): Promise<string[]> {
  const { files } = await env.driver();
  const folder = await folderAt(env, files, path, 'read');
  const entries = await files.list(folder).catch((error: unknown) => {
    throw hostFailure(error, path);
  });
  return entries.map(({ name }) => name);
}

export async function linkText(env: HostFilesEnv, path: string): Promise<string> {
  const { files } = await env.driver();
  const at = await locate(env, files, path, 'read', 'keep');
  if (!at.stat) throw missing(path);
  return files.readLink(at.path).catch((error: unknown) => {
    throw hostFailure(error, path);
  });
}
