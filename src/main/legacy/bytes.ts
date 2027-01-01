import crc32c from 'crc-32/crc32c.js';

const MiB = 1 << 20;
export const MAX_INPUT = 64 * MiB;
export const MAX_FILES = 256;
export const MAX_KEY = 2 * MiB;
export const MAX_SEQUENCE = (1n << 56n) - 1n;

export function valid(condition: unknown): asserts condition {
  if (!condition) throw new RangeError('invalid snapshot');
}

export class Budget {
  private operations = 250_000;
  remaining = 128 * MiB;
  entry() {
    valid(--this.operations >= 0);
  }
  decoded(bytes: number) {
    this.remaining -= bytes;
    valid(this.remaining >= 0);
  }
}

export class Bytes {
  private position = 0;
  constructor(readonly data: Buffer) {}
  get remaining() {
    return this.data.length - this.position;
  }
  get offset() {
    return this.position;
  }
  take(size: number): Buffer {
    valid(size >= 0 && size <= this.remaining);
    const start = this.position;
    this.position += size;
    return this.data.subarray(start, this.position);
  }
  byte() {
    return this.take(1).readUInt8();
  }
  uint() {
    return this.take(4).readUInt32LE();
  }
  uint64() {
    return this.take(8).readBigUInt64LE();
  }
  integer() {
    let n = 0n;
    for (let shift = 0n; shift < 64n; shift += 7n) {
      const b = this.byte();
      n |= BigInt(b & 127) << shift;
      if (b < 128) {
        valid(n <= BigInt(Number.MAX_SAFE_INTEGER));
        return Number(n);
      }
    }
    throw new RangeError('invalid varint');
  }
  field() {
    return this.take(this.integer());
  }
}

export function verifyCrc(check: number, bytes: Buffer) {
  const n = crc32c.buf(bytes);
  valid((((n >>> 15) | (n << 17)) + 0xa282ead8) >>> 0 === check);
}

export type Visit = (key: Buffer, value: Buffer | undefined, seq: bigint) => void;
