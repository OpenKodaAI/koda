import * as fs from 'node:fs/promises';
import { isAbsolute, join, posix } from 'node:path';
import ssh2 from 'ssh2';
import type { SFTPWrapper, Attributes, FileEntry } from 'ssh2';

const { STATUS_CODE } = ssh2.utils.sftp;

interface OpenFolder {
  entries: FileEntry[];
}
type Handle = { file: fs.FileHandle } | { folder: OpenFolder };

const attrsOf = (s: Awaited<ReturnType<typeof fs.lstat>>): Attributes => ({
  mode: Number(s.mode),
  uid: Number(s.uid),
  gid: Number(s.gid),
  size: Number(s.size),
  atime: Math.floor(Number(s.atimeMs) / 1_000),
  mtime: Math.floor(Number(s.mtimeMs) / 1_000),
});

/** Version 3 of SFTP over a real folder. It has no OpenSSH extension: the container has them. */
export function serveSftp(sftp: SFTPWrapper, home: string): void {
  const handles = new Map<number, Handle>();
  let serial = 0;
  /** `/C:/x` is how a Windows host says a path. Its drive is the root of this computer. */
  const at = (path: string) => {
    const plain = path.replace(/^\/[A-Za-z]:(?=\/)/, '');
    return isAbsolute(plain) ? plain : join(home, plain);
  };

  function answer(id: number, work: () => Promise<void>): void {
    work().catch((error: unknown) => {
      const { code } = error as NodeJS.ErrnoException;
      const status =
        code === 'ENOENT' || code === 'ENOTDIR'
          ? STATUS_CODE.NO_SUCH_FILE
          : code === 'EACCES' || code === 'EPERM'
            ? STATUS_CODE.PERMISSION_DENIED
            : STATUS_CODE.FAILURE;
      sftp.status(id, status, code ?? 'failure');
    });
  }
  const ok = (id: number) => sftp.status(id, STATUS_CODE.OK);
  function add(id: number, handle: Handle): void {
    serial += 1;
    handles.set(serial, handle);
    const name = Buffer.alloc(4);
    name.writeUInt32BE(serial);
    sftp.handle(id, name);
  }
  function fileOf(name: Buffer): fs.FileHandle {
    const handle = name.length === 4 ? handles.get(name.readUInt32BE()) : undefined;
    if (!handle || !('file' in handle)) throw new Error('No such handle');
    return handle.file;
  }
  async function setAttributes(path: string, attrs: Attributes): Promise<void> {
    // The client leaves out what it does not set, so each one is optional here.
    const given: Partial<Attributes> = attrs;
    if (given.mode !== undefined) await fs.chmod(path, given.mode & 0o7777);
    if (given.mtime !== undefined) await fs.utimes(path, given.atime ?? given.mtime, given.mtime);
    if (given.size !== undefined) await fs.truncate(path, given.size);
  }

  sftp
    .on('OPEN', (id, path, flags, attrs) =>
      answer(id, async () => {
        const mode = ssh2.utils.sftp.flagsToString(flags);
        const given: Partial<Attributes> = attrs;
        add(id, { file: await fs.open(at(path), mode ?? 'r', (given.mode ?? 0o666) & 0o7777) });
      }),
    )
    .on('READ', (id, name, offset, length) =>
      answer(id, async () => {
        const buffer = Buffer.alloc(Math.min(length, 256 * 1024));
        const { bytesRead } = await fileOf(name).read(buffer, 0, buffer.length, offset);
        if (bytesRead === 0) sftp.status(id, STATUS_CODE.EOF);
        else sftp.data(id, buffer.subarray(0, bytesRead));
      }),
    )
    .on('WRITE', (id, name, offset, data) =>
      answer(id, async () => {
        await fileOf(name).write(data, 0, data.length, offset);
        ok(id);
      }),
    )
    .on('FSTAT', (id, name) =>
      answer(id, async () => sftp.attrs(id, attrsOf(await fileOf(name).stat()))),
    )
    .on('CLOSE', (id, name) =>
      answer(id, async () => {
        const key = name.readUInt32BE();
        const handle = handles.get(key);
        handles.delete(key);
        if (handle && 'file' in handle) await handle.file.close();
        ok(id);
      }),
    )
    .on('OPENDIR', (id, path) =>
      answer(id, async () => {
        const names = await fs.readdir(at(path));
        const entries = await Promise.all(
          names.map(async (filename) => {
            const attrs = attrsOf(await fs.lstat(join(at(path), filename)));
            return { filename, longname: filename, attrs };
          }),
        );
        add(id, { folder: { entries } });
      }),
    )
    .on('READDIR', (id, name) =>
      answer(id, async () => {
        const handle = handles.get(name.readUInt32BE());
        if (!handle || !('folder' in handle)) throw new Error('No such handle');
        const page = handle.folder.entries.splice(0, 100);
        if (page.length === 0) sftp.status(id, STATUS_CODE.EOF);
        else sftp.name(id, page);
        await Promise.resolve();
      }),
    )
    .on('LSTAT', (id, path) =>
      answer(id, async () => sftp.attrs(id, attrsOf(await fs.lstat(at(path))))),
    )
    .on('STAT', (id, path) =>
      answer(id, async () => sftp.attrs(id, attrsOf(await fs.stat(at(path))))),
    )
    .on('SETSTAT', (id, path, attrs) =>
      answer(id, async () => {
        await setAttributes(at(path), attrs);
        ok(id);
      }),
    )
    .on('REMOVE', (id, path) => answer(id, async () => (await fs.unlink(at(path)), ok(id))))
    .on('RMDIR', (id, path) => answer(id, async () => (await fs.rmdir(at(path)), ok(id))))
    .on('MKDIR', (id, path, attrs) =>
      answer(id, async () => {
        const given: Partial<Attributes> = attrs;
        await fs.mkdir(at(path), (given.mode ?? 0o777) & 0o7777);
        ok(id);
      }),
    )
    .on('RENAME', (id, from, to) =>
      answer(id, async () => {
        // Version 3 refuses to replace a file, and so does OpenSSH without its extension.
        const taken = await fs.lstat(at(to)).then(
          () => true,
          () => false,
        );
        if (taken) return void sftp.status(id, STATUS_CODE.FAILURE, 'EEXIST');
        await fs.rename(at(from), at(to));
        ok(id);
      }),
    )
    .on('REALPATH', (id, path) =>
      answer(id, async () => {
        const full = await fs.realpath(at(path)).catch(() => posix.normalize(at(path)));
        sftp.name(id, [{ filename: full, longname: full, attrs: {} as Attributes }]);
      }),
    )
    .on('READLINK', (id, path) =>
      answer(id, async () => {
        const target = await fs.readlink(at(path));
        sftp.name(id, [{ filename: target, longname: target, attrs: {} as Attributes }]);
      }),
    )
    .on('SYMLINK', (id, path, target) =>
      answer(id, async () => (await fs.symlink(target, at(path)), ok(id))),
    )
    .on('close', () => {
      for (const handle of handles.values())
        if ('file' in handle) void handle.file.close().catch(() => undefined);
      handles.clear();
    });
}
