/** The few DER forms that a self-signed certificate needs (X.690). Writes only. */

export function der(tag: number, ...parts: readonly Uint8Array[]): Buffer {
  const body = Buffer.concat(parts);
  const size: number[] = [];
  if (body.length < 0x80) size.push(body.length);
  else {
    for (let left = body.length; left > 0; left = Math.floor(left / 256)) size.unshift(left % 256);
    size.unshift(0x80 | size.length);
  }
  return Buffer.concat([Buffer.from([tag, ...size]), body]);
}

export const sequence = (...parts: readonly Uint8Array[]) => der(0x30, ...parts);
export const octets = (bytes: Uint8Array) => der(0x04, bytes);
/** All bits are used. */
export const bits = (bytes: Uint8Array) => der(0x03, Buffer.from([0]), bytes);
export const flag = (value: boolean) => der(0x01, Buffer.from([value ? 0xff : 0]));
/** `[n]` around a whole value. */
export const explicit = (n: number, value: Uint8Array) => der(0xa0 | n, value);

/** A number that is never negative: a first byte with the high bit gets a zero before it. */
export function integer(bytes: Uint8Array): Buffer {
  let from = 0;
  while (from < bytes.length - 1 && bytes[from] === 0) from += 1;
  const rest = bytes.subarray(from);
  return der(0x02, ...((rest[0] ?? 0) & 0x80 ? [Buffer.from([0])] : []), rest);
}

export function oid(dotted: string): Buffer {
  const [first = 0, second = 0, ...rest] = dotted.split('.').map(Number);
  const bytes = [first * 40 + second];
  for (const part of rest) {
    const groups = [part & 0x7f];
    for (let left = part >>> 7; left > 0; left >>>= 7) groups.unshift((left & 0x7f) | 0x80);
    bytes.push(...groups);
  }
  return der(0x06, Buffer.from(bytes));
}

/** `UTCTime` until 2049 and `GeneralizedTime` after it (RFC 5280 §4.1.2.5). */
export function time(iso: string): Buffer {
  const digits = `${iso.slice(0, 19).replace(/[-:T]/g, '')}Z`;
  return Number(iso.slice(0, 4)) < 2050
    ? der(0x17, Buffer.from(digits.slice(2)))
    : der(0x18, Buffer.from(digits));
}
