import { describe, expect, it } from 'vitest';
import { trayPicture, type TrayLook } from './picture';

const LOOKS: TrayLook[] = ['normal', 'controlling', 'paused'];
/** BGRA of the dot at this part of the picture. */
function dot(pixels: Buffer, size: number, x: number, y: number) {
  const at = (Math.floor(y * size) * size + Math.floor(x * size)) * 4;
  return [...pixels.subarray(at, at + 4)];
}

describe('the pictures of the tray', () => {
  it.each([16, 20, 24, 32, 48, 22, 44])(
    'has every look at %i dots a side, each its own',
    (size) => {
      const all = LOOKS.flatMap((look) =>
        [false, true].map((template) => trayPicture(look, size, template)),
      );
      for (const pixels of all) {
        expect(pixels).toHaveLength(size * size * 4);
        // Colours multiplied by the alpha can never be over it.
        for (let at = 0; at < pixels.length; at += 4)
          expect(Math.max(...pixels.subarray(at, at + 3))).toBeLessThanOrEqual(pixels[at + 3] ?? 0);
      }
      expect(new Set(all.map((pixels) => pixels.toString('base64'))).size).toBe(all.length);
    },
  );

  it('draws the bot of the icon with its eyes, and shuts them for a pause', () => {
    const eye = [9.9 / 32, 13 / 32] as const;
    const [blue = 0, green = 0, red = 0, alpha] = dot(
      trayPicture('normal', 32, false),
      ...([32, 0.5, 0.2] as const),
    );
    expect(dot(trayPicture('normal', 32, false), 32, ...eye)).toEqual([0xe5, 0xf1, 0xf7, 0xff]);
    // Violet: more blue than red, and more red than green.
    expect([blue > red, red > green, alpha]).toEqual([true, true, 0xff]);
    expect(dot(trayPicture('controlling', 32, false), 32, 0.5, 0.2)).toEqual([
      ...[0x26, 0x26, 0xc8, 0xff],
    ]);
    // Above the middle of the eye: open, and shut.
    const above = [9.9 / 32, 10 / 32] as const;
    expect(dot(trayPicture('normal', 32, false), 32, ...above)[1]).toBe(0xf1);
    expect(dot(trayPicture('paused', 32, false), 32, ...above)[1]).toBeLessThan(0xc0);
  });

  it('gives macOS only an alpha, with holes for the eyes', () => {
    const pixels = trayPicture('normal', 32, true);
    expect(dot(pixels, 32, 9.9 / 32, 13 / 32)).toEqual([0, 0, 0, 0]);
    expect(dot(pixels, 32, 0.5, 0.2)).toEqual([0, 0, 0, 0xff]);
    expect(dot(pixels, 32, 0, 0)[3]).toBeLessThan(0x80);
  });
});
