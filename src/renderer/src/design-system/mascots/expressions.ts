/**
 * The face of a mascot is two felt pills and nothing else. Each eye is a rounded rectangle
 * described by numbers, so every expression can morph into any other with a spring.
 *
 * Units are the 100×100 mascot viewBox, relative to the face centre. Rotation is in degrees,
 * clockwise. `radius` is a fraction of the shorter side (0.5 = a full pill).
 */
export interface Eye {
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  radius: number;
}

export type EyePair = readonly [left: Eye, right: Eye];

export type ExpressionName =
  | 'neutral'
  | 'blink'
  | 'happy'
  | 'focused'
  | 'surprised'
  | 'sleepy'
  | 'wink'
  | 'quizzical'
  | 'lookLeft'
  | 'lookRight'
  | 'lookUp'
  | 'lookDown'
  | 'sad'
  | 'dizzy'
  | 'excited'
  | 'grimace'
  | 'reading'
  | 'wide';

const GAP = 8;
/** Expressions are authored small and scaled up as one, to tune the face size in one place. */
const SCALE = 1.4;

/** Distance between the eye centres of the neutral face, for eyewear. */
export const EYE_GAP = GAP * 2 * SCALE;

const base: Eye = { x: -GAP, y: 0, width: 6, height: 10.5, rotation: 0, radius: 0.5 };

const scaled = (e: Eye): Eye => ({
  ...e,
  x: e.x * SCALE,
  y: e.y * SCALE,
  width: e.width * SCALE,
  height: e.height * SCALE,
});

/** The right eye as a mirror image of the left. */
const mirror = (left: Eye): Eye => ({ ...left, x: -left.x, rotation: -left.rotation });

/** Both eyes from the left one; `right` overrides the mirrored right eye where they differ. */
const pair = (left: Partial<Eye>, right?: Partial<Eye>): EyePair => {
  const l = { ...base, ...left };
  return [scaled(l), scaled({ ...mirror(l), ...right })];
};

export const expressions: Record<ExpressionName, EyePair> = {
  neutral: pair({}),
  blink: pair({ y: 2.2, width: 7.4, height: 1.8 }),
  happy: pair({ x: -8.5, y: 0.5, width: 8, height: 3.6, rotation: -16 }),
  focused: pair({ x: -8.2, y: 0.8, width: 7.6, height: 4.4, rotation: 15 }),
  surprised: pair({ x: -8.8, y: -1, width: 8.6, height: 12.4 }),
  sleepy: pair({ x: -8.4, y: 2.6, width: 7.6, height: 2.2 }),
  wink: pair({}, { x: GAP + 0.4, y: 2, width: 7.6, height: 2.4, rotation: 0 }),
  quizzical: pair(
    { x: -8.4, y: -1.2, width: 5.6, height: 12 },
    { x: 8.6, y: 1.2, width: 4.4, height: 4.4 },
  ),
  lookLeft: pair({ x: -11.5, width: 5.2, height: 9.6 }, { x: 4.6, width: 5.8, height: 10.4 }),
  lookRight: pair({ x: -4.6, width: 5.8, height: 10.4 }, { x: 11.5, width: 5.2, height: 9.6 }),
  lookUp: pair({ x: -7.6, y: -4.5, width: 5.8, height: 9.6 }),
  lookDown: pair({ x: -7.8, y: 3.8, width: 6.2, height: 7.6 }),
  sad: pair({ x: -8.4, y: 2, width: 5.4, height: 8.6, rotation: -18 }),
  dizzy: pair(
    { x: -8.6, y: 1.6, width: 5, height: 8.4, rotation: 24 },
    { x: 8.6, y: 2.6, width: 6.6, height: 4.4, rotation: 24 },
  ),
  excited: pair({ x: -8.8, y: -1.4, width: 7.6, height: 13.2 }),
  grimace: pair(
    { x: -8.4, y: 1, width: 8.4, height: 3, rotation: 10 },
    { x: 8.2, y: -0.4, width: 5.4, height: 7.6, rotation: -8 },
  ),
  reading: pair({ x: -8, y: 2.6, width: 6.8, height: 5.4, rotation: 6 }),
  wide: pair({ x: -8.6, y: -0.6, width: 7.2, height: 12 }),
};

export const expressionNames = Object.keys(expressions) as ExpressionName[];

/** Moves both eyes together (glances, saccades, pointer follow). */
export function shiftEyes(eyes: EyePair, dx: number, dy: number): EyePair {
  return [
    { ...eyes[0], x: eyes[0].x + dx, y: eyes[0].y + dy },
    { ...eyes[1], x: eyes[1].x + dx, y: eyes[1].y + dy },
  ];
}

/** Scales the height of both eyes around their centres (talking pulse, breathing). */
export function squashEyes(eyes: EyePair, sy: number, sx = 1): EyePair {
  return [
    { ...eyes[0], height: eyes[0].height * sy, width: eyes[0].width * sx },
    { ...eyes[1], height: eyes[1].height * sy, width: eyes[1].width * sx },
  ];
}

/** Blends two poses: `t` 0 is `a`, 1 is `b` (soft smiles, half-closed lids). */
export function mixEyes(a: EyePair, b: EyePair, t: number): EyePair {
  const mix = (from: Eye, to: Eye): Eye => ({
    x: from.x + (to.x - from.x) * t,
    y: from.y + (to.y - from.y) * t,
    width: from.width + (to.width - from.width) * t,
    height: from.height + (to.height - from.height) * t,
    rotation: from.rotation + (to.rotation - from.rotation) * t,
    radius: from.radius + (to.radius - from.radius) * t,
  });
  return [mix(a[0], b[0]), mix(a[1], b[1])];
}

/** Whether an eye can be drawn: positive size, sane rotation and radius. */
export function isValidEye(value: Eye): boolean {
  return (
    Number.isFinite(value.x) &&
    Number.isFinite(value.y) &&
    value.width > 0 &&
    value.height > 0 &&
    Math.abs(value.rotation) <= 90 &&
    value.radius >= 0 &&
    value.radius <= 0.5
  );
}
