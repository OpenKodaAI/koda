/**
 * Archives that depend only on their files: sorted names, one time, no user, no name of the
 * machine. Two builds of one commit with the same Node give the same bytes.
 */
import { crc32, deflateRawSync, gunzipSync, gzipSync, inflateRawSync } from 'node:zlib';

export interface Entry {
  /** With `/`, never at the start. */
  path: string;
  data: Buffer;
  executable: boolean;
}

const sorted = (entries: readonly Entry[]) =>
  [...entries].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

const octal = (value: number, width: number) => value.toString(8).padStart(width - 1, '0') + '\0';

/** A ustar header has 100 bytes for the name and 155 for the folders before it. */
function split(path: string): [name: string, prefix: string] {
  if (Buffer.byteLength(path) <= 100) return [path, ''];
  for (let at = path.indexOf('/'); at !== -1; at = path.indexOf('/', at + 1)) {
    const name = path.slice(at + 1);
    if (Buffer.byteLength(name) <= 100 && at <= 155) return [name, path.slice(0, at)];
  }
  throw new Error('This path is too long for the archive: ' + path);
}

function tarHeader(entry: Entry, seconds: number): Buffer {
  const header = Buffer.alloc(512);
  const [name, prefix] = split(entry.path);
  header.write(name, 0);
  header.write(octal(entry.executable ? 0o755 : 0o644, 8), 100);
  header.write(octal(0, 8), 108);
  header.write(octal(0, 8), 116);
  header.write(octal(entry.data.length, 12), 124);
  header.write(octal(seconds, 12), 136);
  header.write('        ', 148);
  header.write('0', 156);
  header.write('ustar\0' + '00', 257);
  header.write(prefix, 345);
  const sum = header.reduce((total, byte) => total + byte, 0);
  header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  return header;
}

export function tarGz(entries: readonly Entry[], seconds: number, level = 9): Buffer {
  const blocks: Buffer[] = [];
  for (const entry of sorted(entries)) {
    blocks.push(tarHeader(entry, seconds), entry.data);
    blocks.push(Buffer.alloc((512 - (entry.data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks), { level });
}

export interface Listed extends Entry {
  /** What the archive says it is. Only a plain file is allowed in a bundle. */
  kind: 'file' | 'other';
}

const text = (block: Buffer, from: number, to: number) => {
  const part = block.subarray(from, to);
  const end = part.indexOf(0);
  return part.subarray(0, end === -1 ? part.length : end).toString('utf8');
};

export function readTarGz(archive: Buffer): Listed[] {
  const tar = gunzipSync(archive);
  const found: Listed[] = [];
  for (let at = 0; tar[at] !== undefined && tar[at] !== 0;) {
    const header = tar.subarray(at, at + 512);
    const size = Number.parseInt(text(header, 124, 136), 8);
    const prefix = text(header, 345, 500);
    found.push({
      path: (prefix && prefix + '/') + text(header, 0, 100),
      data: tar.subarray(at + 512, at + 512 + size),
      executable: (Number.parseInt(text(header, 100, 108), 8) & 0o111) !== 0,
      kind: header[156] === 0x30 ? 'file' : 'other',
    });
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return found;
}

function dosTime(seconds: number): number {
  const at = new Date(seconds * 1000);
  const date =
    ((at.getUTCFullYear() - 1980) << 9) | ((at.getUTCMonth() + 1) << 5) | at.getUTCDate();
  const time = (at.getUTCHours() << 11) | (at.getUTCMinutes() << 5) | (at.getUTCSeconds() >> 1);
  return date * 0x10000 + time;
}

export function zip(entries: readonly Entry[], seconds: number): Buffer {
  const files: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const entry of sorted(entries)) {
    const name = Buffer.from(entry.path);
    const packed = deflateRawSync(entry.data, { level: 9 });
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE(0x0800, 2);
    common.writeUInt16LE(8, 4);
    common.writeUInt32LE(dosTime(seconds), 6);
    common.writeUInt32LE(crc32(entry.data), 10);
    common.writeUInt32LE(packed.length, 14);
    common.writeUInt32LE(entry.data.length, 18);
    common.writeUInt16LE(name.length, 22);
    const place = Buffer.alloc(14);
    place.writeUInt32LE(((0o100000 | (entry.executable ? 0o755 : 0o644)) * 0x10000) >>> 0, 6);
    place.writeUInt32LE(offset, 10);
    files.push(Buffer.from('PK\x03\x04', 'latin1'), common, name, packed);
    directory.push(Buffer.from('PK\x01\x02\x14\x03', 'latin1'), common, place, name);
    offset += 30 + name.length + packed.length;
  }
  const central = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06', 'latin1');
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, central, end]);
}

export function readZip(archive: Buffer): Listed[] {
  const end = archive.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
  if (end === -1) throw new Error('This is not a zip archive.');
  const found: Listed[] = [];
  let at = archive.readUInt32LE(end + 16);
  for (let left = archive.readUInt16LE(end + 10); left > 0; left--) {
    const length = archive.readUInt16LE(at + 28);
    const local = archive.readUInt32LE(at + 42);
    const start = local + 30 + archive.readUInt16LE(local + 26) + archive.readUInt16LE(local + 28);
    const packed = archive.subarray(start, start + archive.readUInt32LE(at + 20));
    const path = archive.toString('utf8', at + 46, at + 46 + length);
    const mode = archive.readUInt32LE(at + 38) >>> 16;
    found.push({
      path,
      data: archive.readUInt16LE(at + 10) === 0 ? packed : inflateRawSync(packed),
      executable: (mode & 0o111) !== 0,
      kind: path.endsWith('/') || (mode & 0o170000) === 0o120000 ? 'other' : 'file',
    });
    at += 46 + length + archive.readUInt16LE(at + 30) + archive.readUInt16LE(at + 32);
  }
  return found;
}
