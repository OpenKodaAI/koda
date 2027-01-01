import { createHash } from 'node:crypto';
import * as z from 'zod';
import { KodaError } from '../../kernel';
import type { WorkspaceStat } from '../../workspace';
import { workspacePaths } from '../git';
import type { GitInvocation } from '../ports';
import type { ProjectsDeps } from './ports';

/** The rules for the paths of these projects, which can be those of another computer. */
export const pathsOf = (d: { workspace: Pick<ProjectsDeps['workspace'], 'platform'> }) =>
  workspacePaths(d.workspace);

export const hash = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
export function commands(
  d: ProjectsDeps,
  cwd: string,
  signal = new AbortController().signal,
  indexFile?: string,
) {
  return async (
    argv: GitInvocation['argv'],
    options: Omit<GitInvocation, 'argv' | 'cwd' | 'signal'> = {},
  ) => {
    signal.throwIfAborted();
    const result = await d.git.run({
      argv,
      cwd,
      signal,
      ...(indexFile ? { indexFile } : {}),
      ...options,
    });
    signal.throwIfAborted();
    const data = z.string().parse(new TextDecoder('utf-8', { fatal: true }).decode(result.stdout));
    return { ...result, data, text: data.trimEnd() };
  };
}
export function paths(input: readonly string[]) {
  return { stdin: Buffer.from(input.join('\0') + '\0') };
}
export async function readPair<A, B>(first: Promise<A>, second: Promise<B>) {
  const reads = [first, second] as const;
  try {
    return await Promise.all(reads);
  } catch (error) {
    // Keep the refresh lock until the sibling has also stopped, including on cancellation.
    await Promise.allSettled(reads);
    throw error;
  }
}
/**
 * The file that a path from Git's own output names in this checkout. Null when it names none: a
 * nested repository (`dir/`), a denied file, or characters Windows gives another meaning.
 */
export function located(d: ProjectsDeps, root: string, path: string) {
  if (
    (d.workspace.platform === 'win32' && /[\\:]/.test(path)) ||
    path.split('/').some((c) => !c || c === '.' || c === '..' || /^\.git[. ]*$/i.test(c))
  )
    return null;
  const file = pathsOf(d).join(root, path);
  return d.allowed(file) ? file : null;
}
/** `a/b/c` → `a`, `a/b`. */
export function parents(path: string) {
  const names = path.split('/').slice(0, -1);
  return names.map((_, i) => names.slice(0, i + 1).join('/'));
}
/** The first parent of a path that is not a real directory; its kind is null when it is missing. */
export function obstacles(d: ProjectsDeps, root: string) {
  const kinds = new Map<string, WorkspaceStat['kind'] | null>();
  return async (path: string) => {
    for (const parent of parents(path)) {
      let kind = kinds.get(parent);
      if (kind === undefined) {
        kind = (await d.workspace.lstat(pathsOf(d).join(root, parent)))?.kind ?? null;
        kinds.set(parent, kind);
      }
      if (kind !== 'dir') return { path: parent, kind };
    }
    return undefined;
  };
}

export function checked(d: ProjectsDeps, root: string, path: string) {
  d.git.validate(path, 'path');
  const file = located(d, root, path);
  if (!file) throw new KodaError('code.path_denied');
  return file;
}
export async function contained(d: ProjectsDeps, root: string, path: string) {
  const file = checked(d, root, path);
  if ((await d.workspace.realpath(file)) !== file) throw new KodaError('code.path_denied');
  return file;
}
/**
 * The same place, in the letters that its disk has for it. Two names that differ only in those are
 * one folder on most disks of macOS and Windows (R5356). A link on the way leads somewhere else.
 */
export async function placeOf({ workspace }: Pick<ProjectsDeps, 'workspace'>, path: string) {
  const real = await workspace.realpath(path);
  if (real.toLowerCase() !== path.toLowerCase()) throw new KodaError('code.path_denied');
  return real;
}
/** The answers for many files, a few at a time and in their order. */
export async function inGroups<T, R>(items: readonly T[], ask: (item: T) => Promise<R>, size = 32) {
  const answers: R[] = [];
  for (let i = 0; i < items.length; i += size)
    answers.push(...(await Promise.all(items.slice(i, i + size).map(ask))));
  return answers;
}
export function exclusive() {
  const pending = new Map<string, Promise<void>>();
  return {
    busy: (id: string) => pending.has(id),
    async run<T>(id: string, task: () => Promise<T>) {
      const previous = pending.get(id);
      let resolve: () => void = () => {};
      const promise = new Promise<void>((done) => {
        resolve = done;
      });
      pending.set(id, promise);
      try {
        await previous;
        return await task();
      } finally {
        resolve();
        if (pending.get(id) === promise) pending.delete(id);
      }
    },
  };
}
