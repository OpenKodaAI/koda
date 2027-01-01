import { Buffer } from 'node:buffer';

/** What the tray says without words. */
export type TrayLook = 'normal' | 'controlling' | 'paused';

/** The bot of the icon (`scripts/icon.ts`), alone: a menu bar has no room for the ground around it. */
const UNITS = 32;
const MIDDLE = UNITS / 2;
const BODY = { x: 15.6, y: 14.8 };
const EYES = [9.9, 22.1];
const EYE = { y: 13, half: 2.4, tall: 4.4 };
/** Eyes that are shut: everything is paused. */
const LID = { half: 3.4, tall: 1.3 };

type Colour = readonly [number, number, number];
/** Of the body, from its top to its bottom. */
const TOP: Colour = [0xb4, 0xac, 0xff];
const BOTTOM: Colour = [0x6d, 0x5d, 0xb4];
/** The red of the badge. Only here is somebody else at the mouse. */
const RED: Colour = [0xc8, 0x26, 0x26];
const EYE_COLOUR: Colour = [0xf7, 0xf1, 0xe5];

/** Samples along one side of a dot, for soft edges. */
const FINE = 4;

function onBody(look: TrayLook, x: number, y: number): boolean {
  // Round while an agent has the screen, so that the shape says it as well.
  const { x: rx, y: ry } = look === 'controlling' ? { x: MIDDLE, y: MIDDLE } : BODY;
  return Math.hypot((x - MIDDLE) / rx, (y - MIDDLE) / ry) <= 1;
}

function inEye(look: TrayLook, x: number, y: number): boolean {
  const { half, tall } = look === 'paused' ? LID : EYE;
  // A pill, whichever way it lies.
  const round = Math.min(half, tall);
  return EYES.some((middle) => {
    const dx = Math.max(0, Math.abs(x - middle) - (half - round));
    const dy = Math.max(0, Math.abs(y - EYE.y) - (tall - round));
    return Math.hypot(dx, dy) <= round;
  });
}

const colourAt = (look: TrayLook, y: number): Colour => {
  if (look === 'controlling') return RED;
  const down = y / UNITS;
  const mix = (at: 0 | 1 | 2) => TOP[at] + (BOTTOM[at] - TOP[at]) * down;
  return [mix(0), mix(1), mix(2)];
};

/**
 * The picture for `nativeImage.createFromBitmap`: BGRA, each colour already multiplied by its
 * alpha. A `template` has only alpha, and macOS gives it the colour of the menu bar: there the
 * eyes are holes.
 */
export function trayPicture(look: TrayLook, size: number, template: boolean): Buffer {
  const pixels = Buffer.alloc(size * size * 4);
  const step = UNITS / size / FINE;
  for (let row = 0; row < size; row += 1)
    for (let column = 0; column < size; column += 1) {
      let [red, green, blue, alpha] = [0, 0, 0, 0];
      for (let part = 0; part < FINE * FINE; part += 1) {
        const x = (column * FINE + (part % FINE) + 0.5) * step;
        const y = (row * FINE + Math.floor(part / FINE) + 0.5) * step;
        if (!onBody(look, x, y)) continue;
        const eye = inEye(look, x, y);
        if (template && eye) continue;
        alpha += 255;
        if (template) continue;
        const [r, g, b] = eye ? EYE_COLOUR : colourAt(look, y);
        red += r;
        green += g;
        blue += b;
      }
      const dot = [blue, green, red, alpha].map((sum) => Math.round(sum / (FINE * FINE)));
      pixels.set(dot, (row * size + column) * 4);
    }
  return pixels;
}
