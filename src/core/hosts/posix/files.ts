import { posix } from 'node:path';
import type { Readable } from 'node:stream';
import { KodaError, type Clock } from '../../kernel';
import type { HostEntry, HostFiles, HostLink, HostStat } from '../ports';
import type { SftpSession } from '../ssh';

/**
 * File calls on a POSIX host over SFTP (L24b §5.5). One session serves all of them. A failure has
 * the name that Node gives it, so what reads files of this computer understands it too.
 */

const CHUNK = 64 * 1024;
const IN_FLIGHT = 8;
/** A session without work goes, so that it takes no channel and lets an unused link end. */
export const SFTP_IDLE_MS = 30_000;
/** The status codes of version 3 of the protocol. Everything else is 4, "failure". */
const NAMES: Readonly<Record<number, string>> = { 2: 'ENOENT', 3: 'EACCES', 4: 'EIO', 8: 'ENOSYS' };

/** A session, and who still waits for an answer of it. Its end leaves them without one. */
interface Session {
  sftp: SftpSession;
  waiting: Set<() => void>;
}

const KIND = 0o170000;
function kindOf(mode: number): HostStat['kind'] {
  switch (mode & KIND) {
    case 0o100000:
      return 'file';
    case 0o040000:
      return 'dir';
    case 0o120000:
      return 'symlink';
    default:
      return 'other';
  }
}
type Attributes = Parameters<Parameters<SftpSession['lstat']>[1]>[1];
const statOf = ({ mode, size, mtime, uid }: Attributes): HostStat => ({
  kind: kindOf(mode),
  size,
  mtimeMs: mtime * 1_000,
  mode: mode & 0o7777,
  uid,
});

/** What version 3 of the protocol has no request for. */
export interface FileHelp {
  /** Puts a file in the place of another one, in one step. */
  replace(from: string, to: string): Promise<void>;
  /** Whether the disk of this folder has no room for so many bytes. */
  isFull(folder: string, bytes: number): Promise<boolean>;
}

export interface PosixFiles extends HostFiles {
  /** A new file from a stream, one block after the other. What it left behind on a failure goes. */
  upload(path: string, body: Readable, mode: number, signal: AbortSignal): Promise<void>;
}

export function createHostFiles(
  link: Pick<HostLink, 'sftp'>,
  help: FileHelp,
  clock: Clock,
): PosixFiles {
  let opening: Promise<Session> | undefined;
  /** Requests without an answer, and files that are open on the host. */
  let busy = 0;
  let cancelIdle: (() => void) | undefined;

  function session(): Promise<Session> {
    if (opening) return opening;
    const mine = link.sftp().then(
      (sftp) => {
        const waiting: Session['waiting'] = new Set();
        sftp.once('close', () => {
          forget(mine);
          for (const gone of waiting) gone();
        });
        return { sftp, waiting };
      },
      (error: unknown) => {
        forget(mine);
        throw error;
      },
    );
    return (opening = mine);
  }
  function forget(session: Promise<Session>): void {
    if (opening === session) opening = undefined;
  }
  function begin(): void {
    busy += 1;
    cancelIdle?.();
    cancelIdle = undefined;
  }
  function done(): void {
    busy -= 1;
    if (busy > 0) return;
    cancelIdle = clock.setTimer(SFTP_IDLE_MS, () => {
      const last = opening;
      // The next request opens a new one, also while this one ends.
      opening = undefined;
      last?.then(({ sftp }) => sftp.end()).catch(() => undefined);
    });
  }

  /** One request. A session that ends leaves its requests without an answer, so its end answers. */
  async function ask<T>(
    start: (sftp: SftpSession, done: (error: unknown, value?: T) => void) => void,
  ): Promise<T> {
    begin();
    try {
      return await send(start);
    } finally {
      done();
    }
  }
  async function send<T>(
    start: (sftp: SftpSession, done: (error: unknown, value?: T) => void) => void,
  ): Promise<T> {
    const { sftp, waiting } = await session();
    return new Promise<T>((resolve, reject) => {
      const gone = () => reject(new KodaError('host.offline'));
      waiting.add(gone);
      const done = (error: unknown, value?: T) => {
        waiting.delete(gone);
        if (!error) return resolve(value as T);
        const { code } = error as { code?: unknown };
        const name = typeof code === 'number' ? (NAMES[code] ?? 'EIO') : 'EIO';
        reject(Object.assign(new Error(name), { code: name }));
      };
      try {
        start(sftp, done);
      } catch {
        gone();
      }
    });
  }
  const orNull = <T>(work: Promise<T>): Promise<T | null> =>
    work.catch((error: unknown) => {
      if ((error as { code?: unknown }).code === 'ENOENT') return null;
      throw error;
    });

  async function open(path: string, flags: 'r' | 'wx', mode?: number): Promise<Buffer> {
    const handle = await ask<Buffer>((sftp, done) => {
      if (mode === undefined) sftp.open(path, flags, done);
      else sftp.open(path, flags, mode, done);
    });
    begin();
    return handle;
  }
  async function close(handle: Buffer): Promise<void> {
    await ask<undefined>((sftp, done) => sftp.close(handle, done)).catch(() => undefined);
    done();
  }

  /** Runs `work` for each block, some at a time. The first failure ends it. */
  async function blocks(total: number, work: (at: number, length: number) => Promise<void>) {
    let next = 0;
    const runner = async () => {
      while (next < total) {
        const at = next;
        next += CHUNK;
        await work(at, Math.min(CHUNK, total - at));
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(IN_FLIGHT, Math.ceil(total / CHUNK)) }, runner),
    );
  }

  /** What the server gives for one block. It may give less at a time. Undefined at the end. */
  async function readBlock(handle: Buffer, into: Buffer, from: number): Promise<number> {
    let got = 0;
    while (got < into.length) {
      const size = await ask<number>((sftp, done) =>
        sftp.read(handle, into, got, into.length - got, from + got, (error, bytes) => {
          // 1 is the end of the file.
          if ((error as { code?: unknown } | undefined)?.code === 1) done(undefined, 0);
          else done(error, bytes);
        }),
      );
      if (size === 0) break;
      got += size;
    }
    return got;
  }

  /** The protocol says "failure" for a full disk too. */
  async function why(error: unknown, path: string, bytes: number): Promise<unknown> {
    if ((error as { code?: unknown }).code !== 'EIO') return error;
    const full = await help.isFull(posix.dirname(path), bytes).catch(() => false);
    return full ? new KodaError('host.disk_full') : error;
  }
  const write = (handle: Buffer, data: Buffer, at: number, size: number, to: number) =>
    ask<undefined>((sftp, done) => sftp.write(handle, data, at, size, to, done));

  return {
    async upload(path, body, mode, signal) {
      const handle = await open(path, 'wx', mode);
      let at = 0;
      try {
        for await (const chunk of body) {
          signal.throwIfAborted();
          const data = Buffer.from(chunk as Uint8Array);
          const from = at;
          await blocks(data.length, (start, size) =>
            write(handle, data, start, size, from + start),
          );
          at += data.length;
        }
        await close(handle);
      } catch (error) {
        body.destroy();
        await close(handle);
        const cause = await why(error, path, CHUNK);
        await ask<undefined>((sftp, done) => sftp.unlink(path, done)).catch(() => undefined);
        throw signal.aborted ? new KodaError('rpc.cancelled') : cause;
      }
    },
    realpath: (path) => ask<string>((sftp, done) => sftp.realpath(path, done)),
    lstat: (path) => orNull(ask<Attributes>((sftp, done) => sftp.lstat(path, done)).then(statOf)),
    stat: (path) => orNull(ask<Attributes>((sftp, done) => sftp.stat(path, done)).then(statOf)),
    readLink: (path) => ask<string>((sftp, done) => sftp.readlink(path, done)),
    async list(path) {
      const entries = await ask<{ filename: string; attrs: Attributes }[]>((sftp, done) =>
        sftp.readdir(path, done),
      );
      return entries.map(({ filename, attrs }): HostEntry => ({
        name: filename,
        ...statOf(attrs),
      }));
    },
    async read(path, { offset, length }) {
      const handle = await open(path, 'r');
      try {
        const all = Buffer.alloc(length);
        let end = length;
        await blocks(length, async (at, size) => {
          const got = await readBlock(handle, all.subarray(at, at + size), offset + at);
          if (got < size) end = Math.min(end, at + got);
        });
        return all.subarray(0, end);
      } finally {
        await close(handle);
      }
    },
    async create(path, data, mode) {
      const handle = await open(path, 'wx', mode);
      const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
      try {
        await blocks(bytes.length, (at, size) => write(handle, bytes, at, size, at));
      } catch (error) {
        throw await why(error, path, bytes.length);
      } finally {
        await close(handle);
      }
    },
    mkdir: (path, mode) => ask<undefined>((sftp, done) => sftp.mkdir(path, { mode }, done)),
    rename: (from, to) => ask<undefined>((sftp, done) => sftp.rename(from, to, done)),
    async replace(from, to) {
      // An extension of OpenSSH. The plain request refuses a name that is taken.
      let known = true;
      await ask<undefined>((sftp, done) => {
        try {
          sftp.ext_openssh_rename(from, to, done);
        } catch {
          known = false;
          done(undefined);
        }
      });
      if (!known) await help.replace(from, to);
    },
    remove: (path) => ask<undefined>((sftp, done) => sftp.unlink(path, done)),
    chmod: (path, mode) => ask<undefined>((sftp, done) => sftp.chmod(path, mode, done)),
    touch: (path, seconds) =>
      ask<undefined>((sftp, done) => sftp.utimes(path, seconds, seconds, done)),
  };
}
