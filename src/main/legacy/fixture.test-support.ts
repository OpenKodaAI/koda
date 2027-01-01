import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import crc32c from 'crc-32/crc32c.js';
import snappy from 'snappyjs';

export const storageKey = (key: string, origin = 'file://') =>
  Buffer.concat([Buffer.from('_' + origin + '\0'), encoded(key)]);
export const encoded = (s: string, wide = false) =>
  Buffer.concat([Buffer.of(wide ? 0 : 1), Buffer.from(s, wide ? 'utf16le' : 'latin1')]);
export const put = (key: string, s: string, origin?: string) =>
  [storageKey(key, origin), encoded(s, true)] as const;
export type Pair = readonly [Buffer, Buffer?];

function varint(n: number) {
  const out: number[] = [];
  while (n >= 128) {
    out.push((n & 127) | 128);
    n = Math.floor(n / 128);
  }
  return Buffer.from([...out, n]);
}
function u32(n: number) {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
}
function u64(n: bigint) {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(n);
  return b;
}
function field(b: Buffer) {
  return Buffer.concat([varint(b.length), b]);
}
function checksum(b: Buffer) {
  const raw = crc32c.buf(b);
  return u32((((raw >>> 15) | (raw << 17)) + 0xa282ead8) >>> 0);
}
function record(data: Buffer) {
  const parts: Buffer[] = [];
  const size = 32768 - 7;
  for (let i = 0; i < data.length; i += size) {
    const last = i + size >= data.length;
    const type = i === 0 ? (last ? 1 : 2) : last ? 4 : 3;
    const part = data.subarray(i, i + size);
    const bytes = Buffer.concat([Buffer.of(type), part]);
    parts.push(checksum(bytes), Buffer.of(part.length & 255, part.length >>> 8), bytes);
  }
  return Buffer.concat(parts);
}
export function journal(seq: number, pairs: Pair[]) {
  return record(
    Buffer.concat([
      u64(BigInt(seq)),
      u32(pairs.length),
      ...pairs.flatMap(([key, value]) =>
        value ? [Buffer.of(1), field(key), field(value)] : [Buffer.of(0), field(key)],
      ),
    ]),
  );
}
function block(pairs: Pair[], compressed = false) {
  const data = Buffer.concat([
    ...pairs.flatMap(([key, val = Buffer.alloc(0)]) => [
      Buffer.of(0),
      varint(key.length),
      varint(val.length),
      key,
      val,
    ]),
    u32(0),
    u32(1),
  ]);
  const bytes = Buffer.concat([
    compressed ? snappy.compress(data) : data,
    Buffer.of(compressed ? 1 : 0),
  ]);
  return Buffer.concat([bytes, checksum(bytes)]);
}
function table(pairs: Pair[]) {
  const entries = pairs
    .map(([k, v], i) => [Buffer.concat([k, u64(BigInt((i + 1) * 256 + (v ? 1 : 0)))]), v] as const)
    .sort(([a], [b]) => Buffer.compare(a, b));
  const data = block(entries, true);
  const meta = block([]);
  const start = entries[0]![0],
    end = entries.at(-1)![0];
  const index = block([[end, Buffer.concat([varint(0), varint(data.length - 5)])]]);
  const footer = Buffer.alloc(48);
  Buffer.concat([
    varint(data.length),
    varint(meta.length - 5),
    varint(data.length + meta.length),
    varint(index.length - 5),
  ]).copy(footer);
  u64(0xdb4775248b80fb57n).copy(footer, 40);
  const bytes = Buffer.concat([data, meta, index, footer]);
  return {
    bytes,
    addition: Buffer.concat([Buffer.of(7, 0, 2), varint(bytes.length), field(start), field(end)]),
  };
}

export function seedLocalStorage(profile: string, pairs: Pair[], older: Pair[] = []) {
  const dir = join(profile, 'Local Storage', 'leveldb');
  mkdirSync(dir, { recursive: true });
  const files: Record<string, Buffer> = { CURRENT: Buffer.from('MANIFEST-000001\n') };
  const sst = older.length ? table(older) : undefined;
  if (sst) files['000002.ldb'] = sst.bytes;
  files['MANIFEST-000001'] = record(
    Buffer.concat([
      Buffer.of(1),
      field(Buffer.from('leveldb.BytewiseComparator')),
      Buffer.of(2, 3, 3, 4, 4, older.length, 9, 0),
      sst?.addition ?? Buffer.alloc(0),
    ]),
  );
  files['000003.log'] = journal(older.length + 1, [
    [Buffer.from('VERSION'), Buffer.from('1')],
    ...pairs,
  ]);
  for (const [name, data] of Object.entries(files)) writeFileSync(join(dir, name), data);
  return { dir, files };
}
