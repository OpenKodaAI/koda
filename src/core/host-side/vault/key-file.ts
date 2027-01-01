import { Buffer } from 'node:buffer';
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { join } from 'node:path';
import { KodaError } from '../../kernel';
import type { RandomBytes } from '../../secrets';
import type { KeyFileGuard } from './ports';

/** `vault.key` and `vault.key.next` (L03 §5.1.1): `koda-hv1` ‖ key id (16) ‖ key (32). */

export interface VaultKey {
  id: Buffer;
  key: Buffer;
}
export type KeyName = 'vault.key' | 'vault.key.next';

const MAGIC = Buffer.from('koda-hv1', 'latin1');
const ID = 16;
const KEY = 32;
const SIZE = MAGIC.length + ID + KEY;
/** Windows has neither of them. */
const NOFOLLOW = process.platform === 'win32' ? 0 : constants.O_NOFOLLOW;
const NONBLOCK = process.platform === 'win32' ? 0 : constants.O_NONBLOCK;

const insecure = () => new KodaError('vault.key_file_insecure');

export function createKeyFiles(deps: { folder: string; guard: KeyFileGuard; random: RandomBytes }) {
  const { folder, guard, random } = deps;
  const at = (name: KeyName) => join(folder, name);
  const exists = (name: KeyName) => lstatSync(at(name), { throwIfNoEntry: false }) !== undefined;

  /** Windows keeps its folders by itself and opens none of them. */
  function syncFolder(): void {
    if (process.platform === 'win32') return;
    const fd = openSync(folder, 'r');
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }

  const writeAll = (fd: number, bytes: Buffer) => {
    for (let done = 0; done < bytes.length;)
      done += writeSync(fd, bytes, done, bytes.length - done, done);
    fsyncSync(fd);
  };

  function overwrite(name: KeyName): void {
    const fd = openSync(at(name), constants.O_WRONLY | NOFOLLOW | NONBLOCK);
    try {
      // What a link leads to, and a file with a second name, may be anything.
      const stat = fstatSync(fd);
      if (stat.isFile() && stat.nlink === 1) writeAll(fd, random(SIZE));
    } finally {
      closeSync(fd);
    }
  }

  function remove(name: KeyName): void {
    const stat = lstatSync(at(name), { throwIfNoEntry: false });
    if (!stat) return;
    try {
      overwrite(name);
    } catch {
      // Without the right to write it only the name can go.
    }
    if (stat.isDirectory()) rmSync(at(name), { recursive: true, force: true });
    else unlinkSync(at(name));
    syncFolder();
  }

  return {
    exists,
    remove,
    /** A new key, on the disk before this returns. */
    create(name: KeyName): VaultKey {
      const made = { id: random(ID), key: random(KEY) };
      const flags = constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | NOFOLLOW;
      const fd = openSync(at(name), flags, 0o600);
      let written = false;
      try {
        // Nothing is in it before it is ours alone.
        guard.protect(at(name));
        writeAll(fd, Buffer.concat([MAGIC, made.id, made.key]));
        written = true;
      } finally {
        closeSync(fd);
        if (!written) unlinkSync(at(name));
      }
      syncFolder();
      return made;
    },
    /** The key, or nothing when the file is not there. Every other state is an error. */
    read(name: KeyName): VaultKey | undefined {
      const stat = lstatSync(at(name), { throwIfNoEntry: false });
      if (!stat) return undefined;
      if (!stat.isFile()) throw insecure();
      let fd: number;
      try {
        // The other checks are about the open file, so nobody can change it in between.
        fd = openSync(at(name), constants.O_RDONLY | NOFOLLOW | NONBLOCK);
      } catch {
        throw insecure();
      }
      try {
        if (!guard.own(fd, at(name))) throw insecure();
        const bytes = Buffer.alloc(SIZE + 1);
        const length = readSync(fd, bytes, 0, SIZE + 1, 0);
        if (length !== SIZE || !bytes.subarray(0, MAGIC.length).equals(MAGIC)) throw insecure();
        const id = Buffer.from(bytes.subarray(MAGIC.length, MAGIC.length + ID));
        const key = Buffer.from(bytes.subarray(MAGIC.length + ID, SIZE));
        bytes.fill(0);
        return { id, key };
      } finally {
        closeSync(fd);
      }
    },
    /** Step 3 of a rotation. */
    promote(): void {
      renameSync(at('vault.key.next'), at('vault.key'));
      syncFolder();
    },
  };
}
export type KeyFiles = ReturnType<typeof createKeyFiles>;
