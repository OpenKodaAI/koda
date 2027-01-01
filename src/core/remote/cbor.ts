import { KodaError } from '../kernel';

/**
 * The part of CBOR (RFC 8949) that an authenticator writes: whole numbers, bytes, text, lists, maps
 * and the three plain values. The bytes come from a stranger, so depth and count are limited, each
 * length is checked against what is there, and a form that CTAP2 does not allow is refused: an open
 * length, a tag, a fraction, a key twice.
 */

export type CborValue =
  number | string | boolean | null | Uint8Array | readonly CborValue[] | CborMap;
export type CborMap = ReadonlyMap<number | string, CborValue>;

const MAX_DEPTH = 6;
const MAX_ITEMS = 256;
const refused = () => new KodaError('remote.webauthn_invalid', { detail: 'cbor' });
const text = new TextDecoder('utf-8', { fatal: true });

/** One value from `from` on, and where it ends. */
export function readCbor(bytes: Uint8Array, from = 0): { value: CborValue; end: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = from;
  let items = 0;

  function take(count: number): number {
    const start = at;
    if (count > bytes.length - at) throw refused();
    at += count;
    return start;
  }
  function head(): { major: number; info: number } {
    const first = view.getUint8(take(1));
    return { major: first >> 5, info: first & 0x1f };
  }
  function size(info: number): number {
    if (info < 24) return info;
    if (info === 24) return view.getUint8(take(1));
    if (info === 25) return view.getUint16(take(2));
    if (info === 26) return view.getUint32(take(4));
    // 27 is a number of eight bytes and 31 an open length. No length and no id here needs them.
    throw refused();
  }
  function read(depth: number): CborValue {
    items += 1;
    if (depth > MAX_DEPTH || items > MAX_ITEMS) throw refused();
    const { major, info } = head();
    if (major === 7) {
      if (info === 20) return false;
      if (info === 21) return true;
      if (info === 22) return null;
      throw refused();
    }
    const n = size(info);
    if (major === 0) return n;
    if (major === 1) return -1 - n;
    if (major === 2 || major === 3) {
      const part = bytes.slice(take(n), at);
      if (major === 2) return part;
      try {
        return text.decode(part);
      } catch {
        throw refused();
      }
    }
    if (major === 6 || n > MAX_ITEMS) throw refused();
    if (major === 4) return Array.from({ length: n }, () => read(depth + 1));
    const map = new Map<number | string, CborValue>();
    for (let i = 0; i < n; i += 1) {
      const key = read(depth + 1);
      if ((typeof key !== 'number' && typeof key !== 'string') || map.has(key)) throw refused();
      map.set(key, read(depth + 1));
    }
    return map;
  }
  const value = read(0);
  return { value, end: at };
}

/** A map that fills all of `bytes`. */
export function readWholeMap(bytes: Uint8Array): CborMap {
  const { value, end } = readCbor(bytes);
  if (!(value instanceof Map) || end !== bytes.length) throw refused();
  return value;
}
