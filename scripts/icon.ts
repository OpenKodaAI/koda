import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import sharp from 'sharp';

/**
 * The icon of Koda, drawn once: a violet bot on a black ground. `pnpm icon` writes the pictures that
 * electron-builder turns into the icon of each system (L29 §5.1) and the ones that the window shows,
 * and the app of a phone takes its own from the same drawing (L24 §5.12).
 */
export const GROUND = '#161616';
const eye = (x: number, fill: string, dy = 0) =>
  `<rect x="${x}" y="${10.7 + dy}" width="3.42" height="6.2" rx="1.71" fill="${fill}"/>`;
const BOT = [
  '<defs>',
  '<linearGradient id="b" x1="0" y1="0" x2="0" y2="1">',
  '<stop stop-color="#a79dff"/><stop offset=".42" stop-color="#988ef4"/><stop offset="1" stop-color="#6353a2"/></linearGradient>',
  '<radialGradient id="l" cx=".36" cy=".15" r=".5">',
  '<stop stop-color="#cbc7ff"/><stop offset="1" stop-color="#a79dff" stop-opacity="0"/></radialGradient>',
  '<linearGradient id="e" x1="0" y1="0" x2=".3" y2="1"><stop stop-color="#f7f1e5"/><stop offset="1" stop-color="#ddcfbb"/></linearGradient>',
  '</defs>',
  '<ellipse cx="16" cy="16" rx="11.35" ry="10.75" fill="url(#b)"/>',
  '<ellipse cx="16" cy="16" rx="11.35" ry="10.75" fill="url(#l)"/>',
  ...[9.78, 18.8].flatMap((x) => [eye(x, '#2b2350" fill-opacity=".45', 0.28), eye(x, 'url(#e)')]),
].join('');
const drawing = (ground: string, viewBox = '0 0 32 32') =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}">${ground}${BOT}</svg>\n`;

/** To the edge: a phone cuts the corners itself. */
export const ICON = drawing(`<rect width="32" height="32" fill="${GROUND}"/>`);
/**
 * For the launchers of Android, which cut a shape of their own and may make the picture larger first. A
 * mask keeps a circle with 0.4 of the width as its radius. The bot has 0.32.
 */
export const MASKABLE = drawing(
  `<rect x="-2" y="-2" width="36" height="36" fill="${GROUND}"/>`,
  '-2 -2 36 36',
);
/** With its own corners, for the systems that show a picture as it is. */
export const ROUND = drawing(`<rect width="32" height="32" rx="7.4" fill="${GROUND}"/>`);
/** macOS wants a border of a tenth around it, or it looks larger than every other icon. */
const MAC = drawing(
  `<rect width="32" height="32" rx="7.4" fill="${GROUND}"/>`,
  '-3.884 -3.884 39.768 39.768',
);

/** The committed pictures, next to the config that names them. */
export const PICTURES = { 'icon.png': ROUND, 'icon-mac.png': MAC } as const;
export const ICON_SIZE = 1024;
/** The same drawing for the window: its tab, the first start and "About". */
export const APP_ICON = 'src/renderer/src/assets/koda.svg';

/** `density` draws the shapes at their final size instead of making a small picture larger. */
export const picture = (svg: string, size: number) =>
  sharp(Buffer.from(svg), { density: (72 * size) / 32 })
    .resize(size, size)
    .png({ compressionLevel: 9 });

if (process.argv[1] === import.meta.filename) {
  for (const [name, svg] of Object.entries(PICTURES))
    writeFileSync(
      join(import.meta.dirname, 'package/icon', name),
      await picture(svg, ICON_SIZE).toBuffer(),
    );
  writeFileSync(join(import.meta.dirname, '..', APP_ICON), ROUND);
}
