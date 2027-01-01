import { Buffer } from 'node:buffer';

/** Windows shows an overlay of 16 points; this is its bitmap at twice that. */
export const BADGE_SIZE = 32;

/** 3 × 5 dots per sign, one string per row. */
const SIGNS: Record<string, readonly string[]> = {
  '1': ['.#.', '##.', '.#.', '.#.', '###'],
  '2': ['###', '..#', '###', '#..', '###'],
  '3': ['###', '..#', '###', '..#', '###'],
  '4': ['#.#', '#.#', '###', '..#', '..#'],
  '5': ['###', '#..', '###', '..#', '###'],
  '6': ['###', '#..', '###', '#.#', '###'],
  '7': ['###', '..#', '..#', '..#', '..#'],
  '8': ['###', '#.#', '###', '#.#', '###'],
  '9': ['###', '#.#', '###', '..#', '###'],
  '+': ['...', '.#.', '###', '.#.', '...'],
};
/** BGRA. White on a red that keeps 4.5:1 with it on light and dark taskbars. */
const RED = [0x26, 0x26, 0xc8, 0xff];
const WHITE = [0xff, 0xff, 0xff, 0xff];

/** L25 §5.12: the number up to 9, then `9+`. */
export const badgeLabel = (count: number): string => (count > 9 ? '9+' : String(count));

/** A filled circle with the label, as raw BGRA pixels for `nativeImage.createFromBitmap`. */
export function badgeBitmap(count: number): Buffer {
  const label = badgeLabel(count);
  const pixels = Buffer.alloc(BADGE_SIZE * BADGE_SIZE * 4);
  const middle = (BADGE_SIZE - 1) / 2;
  const scale = label.length > 1 ? 3 : 4;
  const width = (label.length * 4 - 1) * scale;
  const left = Math.floor((BADGE_SIZE - width) / 2);
  const top = Math.floor((BADGE_SIZE - 5 * scale) / 2);

  function inked(x: number, y: number): boolean {
    const [column, row] = [Math.floor((x - left) / scale), Math.floor((y - top) / scale)];
    if (column < 0 || row < 0) return false;
    return SIGNS[label.charAt(Math.floor(column / 4))]?.[row]?.charAt(column % 4) === '#';
  }
  for (let y = 0; y < BADGE_SIZE; y += 1)
    for (let x = 0; x < BADGE_SIZE; x += 1)
      if (Math.hypot(x - middle, y - middle) <= BADGE_SIZE / 2)
        pixels.set(inked(x, y) ? WHITE : RED, (y * BADGE_SIZE + x) * 4);
  return pixels;
}
