/**
 * Pixel size of an image from its header (PNG, GIF, JPEG, WebP), for `MediaItem.width/height`
 * (L08 §5.11). Bytes come from a guarded fetch or a file in scope: read defensively, never
 * trusted; an unknown or broken header gives `{ width: 0, height: 0 }` (unknown, L00 §1.6).
 */

export interface ImageSize {
  width: number;
  height: number;
}

const UNKNOWN: ImageSize = { width: 0, height: 0 };

function u16be(b: Uint8Array, i: number): number {
  return ((b[i] ?? 0) << 8) | (b[i + 1] ?? 0);
}
function u16le(b: Uint8Array, i: number): number {
  return (b[i] ?? 0) | ((b[i + 1] ?? 0) << 8);
}
function u24le(b: Uint8Array, i: number): number {
  return u16le(b, i) | ((b[i + 2] ?? 0) << 16);
}
function u32be(b: Uint8Array, i: number): number {
  return ((u16be(b, i) << 16) >>> 0) + u16be(b, i + 2);
}
function ascii(b: Uint8Array, i: number, n: number): string {
  return String.fromCharCode(...b.subarray(i, i + n));
}

function jpeg(b: Uint8Array): ImageSize {
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return UNKNOWN;
    const marker = b[i + 1] ?? 0;
    const length = u16be(b, i + 2);
    const sof = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (sof) return { height: u16be(b, i + 5), width: u16be(b, i + 7) };
    if (length < 2) return UNKNOWN;
    i += 2 + length;
  }
  return UNKNOWN;
}

function webp(b: Uint8Array): ImageSize {
  const chunk = ascii(b, 12, 4);
  if (chunk === 'VP8X') return { width: u24le(b, 24) + 1, height: u24le(b, 27) + 1 };
  if (chunk === 'VP8 ') return { width: u16le(b, 26) & 0x3fff, height: u16le(b, 28) & 0x3fff };
  if (chunk === 'VP8L') {
    const bits =
      ((b[21] ?? 0) | ((b[22] ?? 0) << 8) | ((b[23] ?? 0) << 16) | ((b[24] ?? 0) << 24)) >>> 0;
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  return UNKNOWN;
}

export function imageSize(bytes: Uint8Array): ImageSize {
  if (bytes.length < 24) return UNKNOWN;
  if (ascii(bytes, 1, 3) === 'PNG') return { width: u32be(bytes, 16), height: u32be(bytes, 20) };
  if (ascii(bytes, 0, 3) === 'GIF') return { width: u16le(bytes, 6), height: u16le(bytes, 8) };
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return jpeg(bytes);
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') return webp(bytes);
  return UNKNOWN;
}

/** The image media type a header names, or `null` (the renderer shows only these). */
export function imageMime(bytes: Uint8Array): string | null {
  if (ascii(bytes, 1, 3) === 'PNG') return 'image/png';
  if (ascii(bytes, 0, 3) === 'GIF') return 'image/gif';
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg';
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') return 'image/webp';
  return null;
}
