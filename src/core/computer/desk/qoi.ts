import { KodaError } from '../../kernel';

/** `qoif`, the width, the height, the channels and the color space. */
const HEADER = 14;
const TAIL = 8;
/** No pixel takes more than five bytes. */
export const qoiLimit = (widthPx: number, heightPx: number) =>
  HEADER + widthPx * heightPx * 5 + TAIL;

const broken = () => new KodaError('computer.driver_failed');

/** A picture of `koda-desk` as raw BGRA. The size has to be the one that was asked for. */
export function readQoi(
  file: Uint8Array,
  widthPx: number,
  heightPx: number,
): Uint8Array<ArrayBuffer> {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  if (
    file.length < HEADER + TAIL ||
    view.getUint32(0) !== 0x716f6966 ||
    view.getUint32(4) !== widthPx ||
    view.getUint32(8) !== heightPx
  )
    throw broken();
  const out = Buffer.allocUnsafe(widthPx * heightPx * 4);
  const seen = new Uint8Array(64 * 4);
  const end = file.length - TAIL;
  let [r, g, b, a, run, at] = [0, 0, 0, 255, 0, HEADER];
  for (let to = 0; to < out.length; to += 4) {
    if (run > 0) run -= 1;
    else {
      if (at >= end) throw broken();
      // The tail behind `end` keeps every one of these reads inside the file.
      const tag = file[at++] ?? 0;
      if (tag >= 0xfe) {
        r = file[at++] ?? 0;
        g = file[at++] ?? 0;
        b = file[at++] ?? 0;
        if (tag === 0xff) a = file[at++] ?? 0;
      } else if (tag >> 6 === 0) {
        [r = 0, g = 0, b = 0, a = 0] = seen.subarray(tag * 4, tag * 4 + 4);
      } else if (tag >> 6 === 1) {
        r = (r + ((tag >> 4) & 3) - 2) & 255;
        g = (g + ((tag >> 2) & 3) - 2) & 255;
        b = (b + (tag & 3) - 2) & 255;
      } else if (tag >> 6 === 2) {
        const more = file[at++] ?? 0;
        const green = (tag & 63) - 32;
        r = (r + green - 8 + (more >> 4)) & 255;
        g = (g + green) & 255;
        b = (b + green - 8 + (more & 15)) & 255;
      } else run = tag & 63;
      const slot = ((r * 3 + g * 5 + b * 7 + a * 11) & 63) * 4;
      seen[slot] = r;
      seen[slot + 1] = g;
      seen[slot + 2] = b;
      seen[slot + 3] = a;
    }
    out[to] = b;
    out[to + 1] = g;
    out[to + 2] = r;
    out[to + 3] = 255;
  }
  return out;
}
