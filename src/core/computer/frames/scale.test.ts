import { describe, expect, it } from 'vitest';
import { DEFAULT_LIMITS, movedBy, pictureSize, toDriver, toModel, toPixel } from './scale';

const retina = { x: 0, y: 0, widthPx: 2880, heightPx: 1800, scale: 2 };
const code = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return (error as { code: string }).code;
  }
  return 'ok';
};

describe('pictureSize', () => {
  it.each([
    [800, 600, 800, 600],
    [1568, 733, 1568, 733],
    [3136, 100, 1568, 50],
    [100, 3136, 50, 1568],
    [2880, 1800, 1356, 848],
  ])('L23 §5.3: scales %i×%i to %i×%i', (w, h, width, height) => {
    expect(pictureSize(w, h, DEFAULT_LIMITS)).toMatchObject({ widthPx: width, heightPx: height });
  });

  it('never enlarges and never makes an empty side', () => {
    expect(pictureSize(10, 10, DEFAULT_LIMITS).scale).toBe(1);
    expect(pictureSize(30_000, 2, DEFAULT_LIMITS).heightPx).toBe(1);
  });

  it('keeps the limits of a model profile', () => {
    const size = pictureSize(5120, 2880, { maxWidth: 1024, maxHeight: 768, maxPixels: 500_000 });
    expect(size.widthPx * size.heightPx).toBeLessThanOrEqual(501_000);
    expect(size.widthPx).toBeLessThanOrEqual(1024);
  });
});

describe('coordinates', () => {
  it('L23 AC 1: the scaled centre of 2880×1800 at scale 2 is the logical point (720, 450)', () => {
    const picture = pictureSize(2880, 1800, DEFAULT_LIMITS);
    const pixel = toPixel({ x: picture.widthPx / 2, y: picture.heightPx / 2 }, picture, retina);
    const point = toDriver(pixel, retina, 'darwin');
    expect(Math.round(point.x)).toBe(720);
    expect(Math.round(point.y)).toBe(450);
  });

  it.each([1, 1.25, 1.5, 2])('reaches the four corners at scale factor %d', (scale) => {
    const area = { x: -1920, y: 40, widthPx: 1920 * scale, heightPx: 1080 * scale, scale };
    const picture = pictureSize(area.widthPx, area.heightPx, DEFAULT_LIMITS);
    for (const [cx, cy] of [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
    ] as const) {
      const pixel = toPixel({ x: cx * picture.widthPx, y: cy * picture.heightPx }, picture, area);
      expect(pixel).toEqual({ x: cx * (area.widthPx - 1), y: cy * (area.heightPx - 1) });
      // The others take pixels, macOS takes points. A second display can start left of the first.
      expect(toDriver(pixel, area, 'win32')).toEqual({ x: -1920 + pixel.x, y: 40 + pixel.y });
      const mac = toDriver(pixel, area, 'darwin');
      expect(mac.x).toBeCloseTo(-1920 + pixel.x / scale);
      expect(mac.x).toBeLessThan(0);
      expect(mac.y).toBeLessThan(40 + 1080);
    }
  });

  it('L23 AC 2: takes a point exactly 2 % outside and refuses one beyond it', () => {
    const area = { x: 0, y: 0, widthPx: 1000, heightPx: 500, scale: 1 };
    const picture = pictureSize(1000, 500, DEFAULT_LIMITS);
    expect(toPixel({ x: 1020, y: 510 }, picture, area)).toEqual({ x: 999, y: 499 });
    expect(toPixel({ x: -20, y: -10 }, picture, area)).toEqual({ x: 0, y: 0 });
    for (const at of [
      { x: 1020.001, y: 10 },
      { x: -20.001, y: 10 },
      { x: 10, y: 510.001 },
      { x: 10, y: -10.001 },
      { x: 1030, y: 10 },
      { x: Number.NaN, y: 10 },
      { x: 10, y: Number.POSITIVE_INFINITY },
    ])
      expect(code(() => toPixel(at, picture, area))).toBe('computer.out_of_bounds');
  });

  it('gives the cursor back on the same picture, and null on another screen', () => {
    const picture = pictureSize(2880, 1800, DEFAULT_LIMITS);
    expect(toModel({ x: 720, y: 450 }, picture, retina, 'darwin')).toEqual({
      x: Math.round(1440 * picture.scale),
      y: Math.round(900 * picture.scale),
    });
    expect(toModel({ x: -1, y: 450 }, picture, retina, 'darwin')).toBeNull();
    expect(toModel({ x: 1440, y: 450 }, picture, retina, 'darwin')).toBeNull();
  });

  it('measures a move in points on every system', () => {
    expect(movedBy({ x: 0, y: 0 }, { x: 30, y: 40 }, 2, 'darwin')).toBe(50);
    expect(movedBy({ x: 0, y: 0 }, { x: 60, y: 80 }, 2, 'win32')).toBe(50);
  });
});
