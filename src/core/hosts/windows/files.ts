import * as z from 'zod';
import { KodaError, type Clock } from '../../kernel';
import { createHostFiles, type PosixFiles } from '../posix/files';
import type { HostLink, HostStat } from '../ports';
import type { AskFiles } from './ask';
import { placeOf, transferPath } from './places';

/**
 * Files of a Windows host (L24b §5.30). The bytes go over SFTP. What a name leads to, what is in a
 * folder and each change of a name is asked of the supervisor: SFTP calls a junction a folder,
 * follows it and takes a stream or a device for a file.
 */

const MODE = { file: 0o666, dir: 0o777, symlink: 0o777, other: 0 } as const;
const Kind = z.enum(['file', 'dir', 'symlink', 'other']);
const Whole = z.number().transform((value) => Math.max(0, Math.trunc(value)));
const RealSchema = z.object({ path: z.string().max(32_768) });
const StatSchema = z.object({
  kind: Kind,
  size: Whole,
  mtimeMs: z.number(),
  target: z.string().nullable().default(null),
});
const ListSchema = z.object({
  entries: z.array(z.tuple([z.string().min(1).max(255), Kind, Whole, z.number()])),
});
const CountSchema = z.object({ count: z.number() });

/** An answer of another computer counts only in the form that was asked for. */
export function read<T>(schema: z.ZodType<T>, answer: unknown): T {
  const found = schema.safeParse(answer);
  if (!found.success) throw new KodaError('host.unreachable', { detail: 'an odd answer' });
  return found.data;
}

type Entry = Pick<HostStat, 'kind' | 'size' | 'mtimeMs'>;
/** Windows has no mode and no number of a user. */
const statOf = ({ kind, size, mtimeMs }: Entry): HostStat => ({
  ...{ kind, mtimeMs, mode: MODE[kind], uid: 0 },
  size: kind === 'file' ? size : 0,
});
const orNull = <T>(work: Promise<T>): Promise<T | null> =>
  work.catch((error: unknown) => {
    if ((error as { code?: unknown }).code === 'ENOENT') return null;
    throw error;
  });

export interface WindowsFiles extends PosixFiles {
  /** How much room the disk of a folder has, in bytes. */
  free(path: string): Promise<number>;
}

export function createWindowsFiles(
  link: Pick<HostLink, 'sftp'>,
  ask: AskFiles,
  clock: Clock,
): WindowsFiles {
  const free = async (path: string) =>
    read(CountSchema, await ask({ op: 'free', path: placeOf(path) })).count;
  const bytes = createHostFiles(
    link,
    {
      // Every change of a name is one of the supervisor.
      replace: () => Promise.reject(new KodaError('core.internal')),
      isFull: async (folder, size) => (await free(folder.slice(1))) < size,
    },
    clock,
  );
  const real = async (path: string) =>
    placeOf(read(RealSchema, await ask({ op: 'realpath', path: placeOf(path) })).path);
  const look = async (path: string) =>
    read(StatSchema, await ask({ op: 'lstat', path: placeOf(path) }));
  const lstat = (path: string) => orNull(look(path).then(statOf));

  return {
    free,
    realpath: real,
    lstat,
    stat: (path) =>
      orNull(
        look(path).then(async (found) =>
          statOf(found.kind === 'symlink' ? await look(await real(path)) : found),
        ),
      ),
    async readLink(path) {
      const { target } = await look(path);
      if (target === null) throw Object.assign(new Error('EINVAL'), { code: 'EINVAL' });
      return target;
    },
    async list(path) {
      const { entries } = read(ListSchema, await ask({ op: 'list', path: placeOf(path) }));
      return entries.map(([name, kind, size, mtimeMs]) => ({
        name,
        ...statOf({ kind, size, mtimeMs }),
      }));
    },
    read: (path, range) => bytes.read(transferPath(path), range),
    create: (path, data, mode) => bytes.create(transferPath(path), data, mode),
    upload: (path, body, mode, signal) => bytes.upload(transferPath(path), body, mode, signal),
    mkdir: (path, mode) => bytes.mkdir(transferPath(path), mode),
    remove: (path) => bytes.remove(transferPath(path)),
    // The access list of the folder counts, and a new file has it.
    chmod: () => Promise.resolve(),
    touch: (path, seconds) => bytes.touch(transferPath(path), seconds),
    async rename(from, to) {
      await ask({ op: 'move', from: placeOf(from), to: placeOf(to) });
    },
    async replace(from, to) {
      await ask({ op: 'rename', from: placeOf(from), to: placeOf(to) });
    },
  };
}
