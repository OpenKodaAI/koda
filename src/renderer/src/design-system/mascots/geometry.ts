import type { MascotShape } from '@/domain';
import { seededRandom } from './seed';
import { EYE_GAP } from './expressions';
import { GROUND, shapeDefs, type MascotShapeDef } from './shapes';

type Point = [number, number];

const r1 = (n: number) => Math.round(n * 10) / 10;

/** Silhouette sampled at evenly spaced points along its length, with outward normals. */
interface Outline {
  points: Point[];
  normals: Point[];
}

function sampleRaw(def: MascotShapeDef, count: number): Point[] {
  return Array.from({ length: count }, (_, i) => {
    const theta = -Math.PI / 2 + (i / count) * Math.PI * 2;
    const r = def.radius(theta);
    return [def.cx + Math.cos(theta) * r, def.cy + Math.sin(theta) * r];
  });
}

/** Resamples a closed polyline into `count` points spaced evenly by arc length. */
function resample(raw: Point[], count: number): Point[] {
  const lengths = [0];
  for (let i = 1; i <= raw.length; i++) {
    const a = raw[i - 1]!;
    const b = raw[i % raw.length]!;
    lengths.push(lengths[i - 1]! + Math.hypot(b[0] - a[0], b[1] - a[1]));
  }
  const total = lengths[raw.length]!;
  const out: Point[] = [];
  let seg = 0;
  for (let k = 0; k < count; k++) {
    const target = (k / count) * total;
    while (lengths[seg + 1]! < target) seg++;
    const a = raw[seg]!;
    const b = raw[(seg + 1) % raw.length]!;
    const t = (target - lengths[seg]!) / (lengths[seg + 1]! - lengths[seg]! || 1);
    out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
  }
  return out;
}

const outlines = new Map<string, Outline>();

/** The same for every character of a shape, so each count is worked out once (L27 B5). */
function outlineOf(shape: MascotShape, count: number): Outline {
  const key = `${shape}:${count}`;
  const known = outlines.get(key) ?? outline(shapeDefs[shape] ?? shapeDefs.circle, count);
  outlines.set(key, known);
  return known;
}

function outline(def: MascotShapeDef, count: number): Outline {
  const points = resample(sampleRaw(def, 720), count);
  const normals = points.map((p, i) => {
    const prev = points[(i - 1 + count) % count]!;
    const next = points[(i + 1) % count]!;
    const tx = next[0] - prev[0];
    const ty = next[1] - prev[1];
    const len = Math.hypot(tx, ty) || 1;
    let nx = ty / len;
    let ny = -tx / len;
    if (nx * (p[0] - def.cx) + ny * (p[1] - def.cy) < 0) {
      nx = -nx;
      ny = -ny;
    }
    return [nx, ny] as Point;
  });
  return { points, normals };
}

/** Closed Catmull-Rom spline through the points, as cubic Béziers. */
function smoothPath(points: Point[]): string {
  const n = points.length;
  const parts = [`M${r1(points[0]![0])} ${r1(points[0]![1])}`];
  for (let i = 0; i < n; i++) {
    const p0 = points[(i - 1 + n) % n]!;
    const p1 = points[i]!;
    const p2 = points[(i + 1) % n]!;
    const p3 = points[(i + 2) % n]!;
    const c1: Point = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2: Point = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    parts.push(`C${r1(c1[0])} ${r1(c1[1])} ${r1(c2[0])} ${r1(c2[1])} ${r1(p2[0])} ${r1(p2[1])}`);
  }
  return `${parts.join('')}Z`;
}

/**
 * A ring of fine tufts around the silhouette: each tuft leaves the body along the normal, leans a
 * little with gravity and curls at the tip.
 */
function fringePath(
  { points, normals }: Outline,
  random: () => number,
  { length, inset, offset }: { length: [number, number]; inset: number; offset: number },
): string {
  const n = points.length;
  const parts: string[] = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const p = points[i]!;
    const q = points[j]!;
    const [nx, ny] = normals[i]!;
    const [mx, my] = normals[j]!;
    const base: Point = [p[0] - nx * inset, p[1] - ny * inset];
    const len = length[0] + random() * (length[1] - length[0]);
    // Tip halfway to the next point, pushed out along the averaged normal.
    const ax = (nx + mx) / 2;
    const ay = (ny + my) / 2;
    const lean = (random() - 0.5) * 1.2 + offset;
    const tx = (p[0] + q[0]) / 2 + ax * len - ay * lean;
    const ty = (p[1] + q[1]) / 2 + ay * len + ax * lean + len * 0.18;
    const cx = base[0] + ax * len * 0.55;
    const cy = base[1] + ay * len * 0.55;
    parts.push(
      `${i === 0 ? 'M' : 'L'}${r1(base[0])} ${r1(base[1])}Q${r1(cx)} ${r1(cy)} ${r1(tx)} ${r1(ty)}`,
    );
  }
  return `${parts.join('')}Z`;
}

/** Short strands scattered over the body, combed outward and slightly down. */
function strandPath(
  def: MascotShapeDef,
  random: () => number,
  count: number,
  scale: number,
): string {
  const parts: string[] = [];
  for (let k = 0; k < count; k++) {
    const theta = random() * Math.PI * 2;
    const f = Math.sqrt(random()) * 0.98;
    const r = def.radius(theta) * f;
    const x = def.cx + Math.cos(theta) * r;
    const y = def.cy + Math.sin(theta) * r;
    // Combed outward near the edge, mostly downward in the middle.
    const out = 0.25 + f * 0.75;
    let dx = Math.cos(theta) * out + (random() - 0.5) * 0.5;
    let dy = Math.sin(theta) * out + 0.55 + (random() - 0.5) * 0.5;
    const d = Math.hypot(dx, dy) || 1;
    const len = (1.4 + random() * 1.8) * scale;
    dx = (dx / d) * len;
    dy = (dy / d) * len;
    parts.push(`M${r1(x)} ${r1(y)}l${r1(dx)} ${r1(dy)}`);
  }
  return parts.join('');
}

/** Points where accessories attach, derived from the silhouette. */
export interface MascotAnchors {
  /** Top of the silhouette. */
  top: number;
  /** Where a hat brim sits, and how wide the head reads there. */
  head: { y: number; width: number };
  eyes: { y: number; gap: number };
  /** Just under the eyes, where a moustache or cigar goes. */
  mouth: { y: number };
  /** Left and right silhouette edges at the eye line (headphones). */
  sides: { y: number; left: number; right: number };
  /** Right edge a little below the eyes (earring). */
  ear: { x: number; y: number };
  /** Lower body, where a bow tie or scarf sits, and the body width there. */
  neck: { y: number; width: number; left: number; right: number };
}

function edgesAt(raw: Point[], y: number): [number, number] {
  let left = Infinity;
  let right = -Infinity;
  for (let i = 0; i < raw.length; i++) {
    const a = raw[i]!;
    const b = raw[(i + 1) % raw.length]!;
    if ((a[1] - y) * (b[1] - y) > 0 || a[1] === b[1]) continue;
    const x = a[0] + ((y - a[1]) / (b[1] - a[1])) * (b[0] - a[0]);
    left = Math.min(left, x);
    right = Math.max(right, x);
  }
  return Number.isFinite(left) ? [left, right] : [50, 50];
}

/** Everything drawn for a shape that does not depend on the seed. */
export interface ShapeGeometry {
  def: MascotShapeDef;
  /** Smooth silhouette (also the clip for strands). */
  body: string;
  anchors: MascotAnchors;
}

const shapeCache = new Map<MascotShape, ShapeGeometry>();

export function shapeGeometry(shape: MascotShape): ShapeGeometry {
  const cached = shapeCache.get(shape);
  if (cached) return cached;
  const def = shapeDefs[shape] ?? shapeDefs.circle;
  const raw = sampleRaw(def, 720);
  const top = Math.min(...raw.map((p) => p[1]));
  const headY = top + def.hatSink;
  const sideY = def.eyeY - 1;
  const [sl, sr] = edgesAt(raw, sideY);
  const earY = def.eyeY + 7;
  const neckY = Math.min(def.eyeY + 21, GROUND - 12);
  const [nl, nr] = edgesAt(raw, neckY);
  const geometry: ShapeGeometry = {
    def,
    body: smoothPath(outline(def, 120).points),
    anchors: {
      top,
      head: { y: headY, width: def.hatWidth },
      eyes: { y: def.eyeY, gap: EYE_GAP },
      mouth: { y: def.eyeY + 11 },
      sides: { y: sideY, left: sl, right: sr },
      ear: { x: edgesAt(raw, earY)[1] - 1.5, y: earY },
      neck: { y: neckY, width: nr - nl, left: nl, right: nr },
    },
  };
  shapeCache.set(shape, geometry);
  return geometry;
}

/** The seeded fur for one character. */
export interface FurGeometry {
  /** Long, dark tufts behind the body that give the edge depth. */
  back: string;
  /** Tufts in the body colour that soften the silhouette. */
  front: string;
  /** Strands over the body: shadows and highlights. */
  dark: string;
  light: string;
}

const furCache = new Map<string, FurGeometry>();

/** `fine` doubles the strands for large mascots, where single strands would read as hatching. */
export function furGeometry(shape: MascotShape, seed: string, fine = false): FurGeometry {
  const key = `${shape}:${seed}:${fine ? 'f' : 'm'}`;
  const cached = furCache.get(key);
  if (cached) return cached;
  const def = shapeDefs[shape] ?? shapeDefs.circle;
  const random = seededRandom(`${seed}:fur`);
  const edge = outlineOf(shape, fine ? 240 : 190);
  const coarse = outlineOf(shape, fine ? 190 : 150);
  const density = fine ? 1.7 : 0.75;
  const fur: FurGeometry = {
    back: fringePath(coarse, random, { length: [1.8, 3.4], inset: 2, offset: 0.4 }),
    front: fringePath(edge, random, { length: [1, 2.3], inset: 2.2, offset: -0.3 }),
    dark: strandPath(def, random, Math.round(900 * density), fine ? 0.75 : 1),
    light: strandPath(def, random, Math.round(760 * density), fine ? 0.75 : 1),
  };
  if (furCache.size > 200) furCache.clear();
  furCache.set(key, fur);
  return fur;
}
