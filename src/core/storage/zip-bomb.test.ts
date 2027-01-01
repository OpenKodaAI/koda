import {
  closeSync,
  existsSync,
  ftruncateSync,
  openSync,
  rmSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { join } from 'node:path';
import { deflateRawSync, crc32 } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tempDir, testKernel } from '../kernel/testing';
import { MIGRATIONS } from '../db/testing';
import { hashEntry, inspectArchive } from './archive-inspect';
import { createKnownSchemas } from './schema-hash';
import { AGENT_ARCHIVE_LIMITS, readValidatedZip } from './index';
import { openZipEntry, readZipDirectory } from './zip-read';

/** Review M1 #5: what an archive declares is never what bounds the bytes read from it. */

let dir: ReturnType<typeof tempDir>;
beforeEach(() => (dir = tempDir()));
afterEach(() => dir.cleanup());

interface RawEntry {
  name: string;
  method: 0 | 8;
  data: Buffer;
  /** The uncompressed size the archive claims. */
  declared: number;
  crc: number;
}

/** A zip written by hand, so sizes can lie. */
function rawZip(file: string, entries: RawEntry[]): void {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(e.method, 8);
    local.writeUInt32LE(e.crc, 14);
    local.writeUInt32LE(e.data.length, 18);
    local.writeUInt32LE(e.declared, 22);
    local.writeUInt16LE(name.length, 26);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE((3 << 8) | 20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(e.method, 10);
    cd.writeUInt32LE(e.crc, 16);
    cd.writeUInt32LE(e.data.length, 20);
    cd.writeUInt32LE(e.declared, 24);
    cd.writeUInt16LE(name.length, 28);
    cd.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, name);
    parts.push(local, name, e.data);
    offset += local.length + name.length + e.data.length;
  }
  const cdBytes = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBytes.length, 12);
  eocd.writeUInt32LE(offset, 16);
  writeFileSync(file, Buffer.concat([...parts, cdBytes, eocd]));
}

describe('zip limits (L02 §5.10)', () => {
  it('checks deflated package bytes against both the ratio and the declared size', async () => {
    const path = join(dir.path, 'package.zip');
    const write = (bytes: Buffer, declared: number) =>
      rawZip(path, [
        {
          name: 'sample.txt',
          method: 8,
          data: deflateRawSync(bytes),
          declared,
          crc: crc32(bytes),
        },
      ]);
    const normal = Buffer.from('review me');
    write(normal, normal.length);
    expect(await readValidatedZip(path, AGENT_ARCHIVE_LIMITS)).toMatchObject([
      { name: 'sample.txt', bytes: normal },
    ]);
    const bomb = Buffer.alloc(128 * 1024, 65);
    write(bomb, bomb.length);
    await expect(readValidatedZip(path, AGENT_ARCHIVE_LIMITS)).rejects.toMatchObject({
      code: 'import.too_large',
    });
    write(normal, normal.length + 1);
    await expect(readValidatedZip(path, AGENT_ARCHIVE_LIMITS)).rejects.toMatchObject({
      code: 'import.invalid',
    });
    write(bomb, normal.length);
    await expect(
      readValidatedZip(path, AGENT_ARCHIVE_LIMITS, AbortSignal.abort()),
    ).rejects.toMatchObject({ code: 'rpc.cancelled' });
    await expect(readValidatedZip(path, AGENT_ARCHIVE_LIMITS)).rejects.toMatchObject({
      code: 'import.too_large',
    });
  });

  it('L02 AC 12: a manifest that inflates past its declared size is cut off, not read whole', async () => {
    const kernel = testKernel();
    const schemas = createKnownSchemas(MIGRATIONS, kernel.clock);
    const json = Buffer.from(
      JSON.stringify({
        format: 1,
        appVersion: '1.0.0',
        contractVersion: '0.2.0',
        schemaHead: schemas.current(),
        createdAt: '2026-01-01T00:00:00.000Z',
        counts: {},
        entries: [],
      }),
    );
    // Valid JSON followed by 32 MiB of spaces: it parses, so only a byte count can refuse it.
    const inflated = Buffer.concat([json, Buffer.alloc(32 * 1024 * 1024, 0x20)]);
    const zip = join(dir.path, 'bomb.zip');
    rawZip(zip, [
      {
        name: 'manifest.json',
        method: 8,
        data: deflateRawSync(inflated),
        declared: json.length,
        crc: crc32(inflated),
      },
    ]);
    await expect(
      inspectArchive({ zipPath: zip, dir: join(dir.path, 'x'), freeBytes: undefined, schemas }),
    ).rejects.toMatchObject({
      code: 'export.invalid_archive',
      messageRef: { params: { problems: 'manifest_size' } },
    });
  });

  it('an entry cut off while being copied leaves no partial file behind', async () => {
    const zip = join(dir.path, 'short.zip');
    const data = Buffer.alloc(4096, 0x61);
    // Stored, but declared 100 bytes: the copy stops past them.
    rawZip(zip, [
      { name: 'workspace/agents/a/f', method: 0, data, declared: 100, crc: crc32(data) },
    ]);
    const [entry] = readZipDirectory(zip);
    if (!entry) throw new Error('no entry');
    const dest = join(dir.path, 'copy');
    await expect(
      hashEntry(zip, { ...entry, compressedSize: data.length }, dest),
    ).rejects.toMatchObject({
      code: 'export.invalid_archive',
    });
    expect(existsSync(dest)).toBe(false);
  });

  it('L02 AC 12: a central directory larger than 64 MiB is refused before it is read', () => {
    const zip = join(dir.path, 'huge-cd.zip');
    const size = 65 * 1024 * 1024;
    const fd = openSync(zip, 'w');
    ftruncateSync(fd, size); // sparse: no 65 MiB written
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(1, 8);
    eocd.writeUInt16LE(1, 10);
    eocd.writeUInt32LE(size - 22, 12);
    eocd.writeUInt32LE(0, 16);
    writeSync(fd, eocd, 0, 22, size - 22);
    closeSync(fd);
    expect(() => readZipDirectory(zip)).toThrow(
      expect.objectContaining({
        messageRef: expect.objectContaining({ params: { problem: 'directory_too_large' } }),
      }),
    );
  });
});

describe('an entry that cannot be read (L02 §5.10)', () => {
  const text = Buffer.from('a page of notes\n'.repeat(400));
  const read = async (file: string) => {
    const entry = readZipDirectory(file)[0];
    if (!entry) throw new Error('no entry');
    return hashEntry(file, entry);
  };

  it('is a refused archive when its compressed bytes are damaged, and the Core lives on', async () => {
    const file = join(dir.path, 'damaged.zip');
    // Block type 3 does not exist, so the inflater fails at its first byte.
    const data = Buffer.from(deflateRawSync(text));
    data[0] = 0x07;
    rawZip(file, [{ name: 'notes.md', method: 8, data, declared: text.length, crc: crc32(text) }]);
    await expect(read(file)).rejects.toMatchObject({ code: 'export.invalid_archive' });
  });

  it('is a refused archive when the file is gone meanwhile', async () => {
    const file = join(dir.path, 'gone.zip');
    rawZip(file, [
      { name: 'notes.md', method: 0, data: text, declared: text.length, crc: crc32(text) },
    ]);
    const entry = readZipDirectory(file)[0];
    if (!entry) throw new Error('no entry');
    const stream = openZipEntry(file, entry);
    rmSync(file);
    await expect(stream.toArray()).rejects.toMatchObject({ code: 'export.invalid_archive' });
  });
});
