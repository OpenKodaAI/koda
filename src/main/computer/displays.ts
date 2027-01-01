import type { Display } from '@koda/contracts/computer-bridge';
import type { Box } from './own-windows';

/** A screen as Electron tells it, in its own unit (points, or pixels divided by the scale). */
export interface NativeDisplay {
  id: number;
  label: string;
  scaleFactor: number;
  bounds: Box;
}

export interface DisplaySpace {
  platform: string;
  /** The place in pixels. Windows and Linux have it, macOS does not. */
  toPixels?(box: Box): Box;
}

/** macOS injects in points, the others in pixels (L23 §5.3). */
export function toDriverBox({ platform, toPixels }: DisplaySpace, box: Box): Box {
  return platform === 'darwin' || !toPixels ? box : toPixels(box);
}

export function describeDisplays(
  displays: readonly NativeDisplay[],
  primaryId: number,
  space: DisplaySpace,
): Display[] {
  return displays.slice(0, 32).map(({ id, label, scaleFactor, bounds }) => {
    const box = toDriverBox(space, bounds);
    const points = space.platform === 'darwin' || !space.toPixels;
    const pixels = (length: number) =>
      Math.max(1, Math.round(points ? length * scaleFactor : length));
    return {
      id: String(id),
      label: label.slice(0, 200),
      primary: id === primaryId,
      x: box.x,
      y: box.y,
      widthPx: pixels(box.width),
      heightPx: pixels(box.height),
      scale: scaleFactor,
    };
  });
}
