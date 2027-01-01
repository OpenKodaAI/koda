import type { DriverPoint } from '@koda/contracts/computer-driver';
import { KodaError } from '../../kernel';
import type { ScreenshotLimits } from '../ports';
import { pictureSize, type PictureSize } from './picture-size';

/** Sizes and coordinates of pictures (L23 §5.3). Pure functions. */

/** Of a model whose profile gives none. */
export const DEFAULT_LIMITS: ScreenshotLimits = {
  maxWidth: 1568,
  maxHeight: 1568,
  maxPixels: 1_150_000,
};
/** A point may miss the picture by this part of its side. It is clamped to the edge. */
const TOLERANCE = 0.02;

export { pictureSize, type PictureSize };

/** A region of the screen that a picture shows, in the space of the driver. */
export interface ScreenArea {
  x: number;
  y: number;
  widthPx: number;
  heightPx: number;
  scale: number;
}

/** Exactly 2 % outside still counts as the edge. The size times 50 keeps the comparison exact. */
function outside(value: number, size: number): boolean {
  const over = value < 0 ? -value : value - size;
  return !Number.isFinite(value) || over * (1 / TOLERANCE) > size;
}

/**
 * A coordinate of the model on a picture, as a pixel of the screen that the picture shows. Rejects
 * with `computer.out_of_bounds` more than 2 % outside.
 */
export function toPixel(
  at: { x: number; y: number },
  picture: PictureSize,
  source: { widthPx: number; heightPx: number },
): { x: number; y: number } {
  if (outside(at.x, picture.widthPx) || outside(at.y, picture.heightPx))
    throw new KodaError('computer.out_of_bounds', {
      params: { widthPx: picture.widthPx, heightPx: picture.heightPx },
    });
  const clamp = (value: number, size: number) =>
    Math.min(size - 1, Math.max(0, Math.round(value / picture.scale)));
  return { x: clamp(at.x, source.widthPx), y: clamp(at.y, source.heightPx) };
}

/** A pixel of a screen in the space of the driver: points on macOS, pixels elsewhere. */
export function toDriver(
  pixel: { x: number; y: number },
  area: ScreenArea,
  platform: string,
): DriverPoint {
  const unit = platform === 'darwin' ? area.scale : 1;
  return { x: area.x + pixel.x / unit, y: area.y + pixel.y / unit };
}

/** The other way, for `cursor_position`. Null when the cursor is on another screen. */
export function toModel(
  at: DriverPoint,
  picture: PictureSize,
  area: ScreenArea,
  platform: string,
): { x: number; y: number } | null {
  const unit = platform === 'darwin' ? area.scale : 1;
  const x = (at.x - area.x) * unit;
  const y = (at.y - area.y) * unit;
  if (x < 0 || y < 0 || x >= area.widthPx || y >= area.heightPx) return null;
  return { x: Math.round(x * picture.scale), y: Math.round(y * picture.scale) };
}

/** How far the pointer moved, in points of the screen (24 of them pause a session). */
export function movedBy(
  from: DriverPoint,
  to: DriverPoint,
  scale: number,
  platform: string,
): number {
  const distance = Math.hypot(to.x - from.x, to.y - from.y);
  return platform === 'darwin' ? distance : distance / scale;
}
