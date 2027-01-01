import type { MascotShape } from '@/domain';

/**
 * Plush silhouettes, in a 100×100 viewBox. Every body is described as a polar radius around a
 * centre, which makes it easy to sample evenly for the fur fringe and to find anchor points for
 * accessories. Bodies rest on the ground line at y = GROUND.
 */
export const GROUND = 90.5;

export interface MascotShapeDef {
  id: MascotShape;
  /** Centre the polar radius is measured from. */
  cx: number;
  cy: number;
  /** Distance from the centre to the silhouette along angle `theta` (radians, y down). */
  radius: (theta: number) => number;
  /** Centre of the face (the eye line). */
  eyeY: number;
  /** Fine-tuning for hats: how far below the top the brim sits, and how wide the head reads. */
  hatSink: number;
  hatWidth: number;
}

const superellipse = (a: number, b: number, n: number) => (theta: number) => {
  const c = Math.abs(Math.cos(theta)) / a;
  const s = Math.abs(Math.sin(theta)) / b;
  return (c ** n + s ** n) ** (-1 / n);
};

/** Far exit of a ray from (cx, cy) through a circle, or 0 when it misses. */
function rayCircle(cx: number, cy: number, theta: number, x: number, y: number, r: number) {
  const dx = Math.cos(theta);
  const dy = Math.sin(theta);
  const ox = cx - x;
  const oy = cy - y;
  const b = ox * dx + oy * dy;
  const c = ox * ox + oy * oy - r * r;
  const disc = b * b - c;
  if (disc < 0) return 0;
  return -b + Math.sqrt(disc);
}

const cloudPuffs: [number, number, number][] = [
  [50, 66, 22],
  [29, 70, 16.5],
  [71, 70, 16.5],
  [37, 48, 15],
  [61, 44, 18],
];

const defs: MascotShapeDef[] = [
  {
    id: 'circle',
    cx: 50,
    cy: 57,
    radius: superellipse(35, 33.5, 2),
    eyeY: 50,
    hatSink: 7,
    hatWidth: 44,
  },
  {
    id: 'square',
    cx: 50,
    cy: 58.5,
    radius: superellipse(33, 32, 4.2),
    eyeY: 51,
    hatSink: 3,
    hatWidth: 46,
  },
  {
    id: 'diamond',
    cx: 50,
    cy: 56,
    radius: (theta) => superellipse(31, 31, 3.4)(theta - Math.PI / 4),
    eyeY: 51,
    hatSink: 13,
    hatWidth: 38,
  },
  {
    id: 'cloud',
    cx: 50,
    cy: 62,
    radius: (theta) => {
      let r = 0;
      for (const [x, y, radius] of cloudPuffs)
        r = Math.max(r, rayCircle(50, 62, theta, x, y, radius));
      const sin = Math.sin(theta);
      if (sin > 0.05) r = Math.min(r, (GROUND - 62) / sin);
      return r;
    },
    eyeY: 59,
    hatSink: 6,
    hatWidth: 38,
  },
  {
    id: 'drop',
    cx: 50,
    cy: 61.5,
    radius: (theta) => 29 * (1 + 0.5 * Math.max(0, -Math.sin(theta)) ** 9),
    eyeY: 60,
    hatSink: 14,
    hatWidth: 34,
  },
  {
    id: 'capsule',
    cx: 50,
    cy: 55.5,
    radius: superellipse(26, 35, 2.7),
    eyeY: 45,
    hatSink: 4,
    hatWidth: 40,
  },
  {
    id: 'star',
    cx: 50,
    cy: 58,
    radius: (theta) => {
      const phi = theta + Math.PI / 2;
      return 36 * (0.7 + 0.3 * ((1 + Math.cos(5 * phi)) / 2) ** 1.4);
    },
    eyeY: 56,
    hatSink: 10,
    hatWidth: 30,
  },
  {
    id: 'bean',
    cx: 50,
    cy: 57,
    radius: (theta) => {
      // A kidney bean standing on end, leaning a little, with a soft dent on one side.
      const t = theta + 0.3;
      const base = superellipse(28, 35, 2.3)(t);
      const away = Math.atan2(Math.sin(t - Math.PI), Math.cos(t - Math.PI));
      return base * (1 - 0.2 * Math.exp(-(away * away) / 0.3));
    },
    eyeY: 50,
    hatSink: 6,
    hatWidth: 40,
  },
];

/** Every silhouette keyed by name. */
export const shapeDefs = Object.fromEntries(defs.map((def) => [def.id, def])) as Record<
  MascotShape,
  MascotShapeDef
>;

/** All mascot shapes, in display order. */
export const mascotShapes: readonly MascotShape[] = defs.map((def) => def.id);
