/** Pure math for charts: nice ticks, linear scales and smooth paths. */

export type ChartPoint = readonly [x: number, y: number];

/** Rounds a raw step to the nearest 1, 2 or 5 × 10ⁿ (geometric thresholds, as in d3). */
function niceStep(raw: number): number {
  const power = 10 ** Math.floor(Math.log10(raw));
  const fraction = raw / power;
  const nice =
    fraction >= Math.sqrt(50) ? 10 : fraction >= Math.sqrt(10) ? 5 : fraction >= Math.SQRT2 ? 2 : 1;
  return nice * power;
}

/** Evenly spaced round tick values covering [min, max], about `count` of them. */
export function niceTicks(min: number, max: number, count = 4): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [0];
  if (min === max) {
    if (min === 0) return [0, 1];
    const pad = Math.abs(min) * 0.5;
    return niceTicks(Math.min(0, min - pad), max + pad, count);
  }
  const lo = Math.min(min, max);
  const hi = Math.max(min, max);
  const step = niceStep((hi - lo) / Math.max(1, count));
  const start = Math.floor(lo / step) * step;
  const end = Math.ceil(hi / step) * step;
  const ticks: number[] = [];
  for (let value = start; value <= end + step / 2; value += step) {
    // Kill floating point dust (0.30000000000000004).
    ticks.push(Number(value.toPrecision(12)));
  }
  return ticks;
}

/** Maps a domain linearly onto a range. Degenerate domains map to the range's start. */
export function linearScale(
  [d0, d1]: readonly [number, number],
  [r0, r1]: readonly [number, number],
): (value: number) => number {
  const span = d1 - d0;
  if (span === 0) return () => r0;
  return (value) => r0 + ((value - d0) / span) * (r1 - r0);
}

const fmt = (n: number) => Math.round(n * 100) / 100;

/** Straight polyline through the points. */
export function linePath(points: readonly ChartPoint[]): string {
  return points.map(([x, y], i) => `${i ? 'L' : 'M'}${fmt(x)} ${fmt(y)}`).join('');
}

/**
 * Smooth curve through the points that never overshoots between them
 * (monotone cubic interpolation, Fritsch–Carlson). Points must be sorted by x.
 */
export function monotonePath(points: readonly ChartPoint[]): string {
  const n = points.length;
  if (n < 3) return linePath(points);

  const dx: number[] = [];
  const slope: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    const h = points[i + 1]![0] - points[i]![0];
    dx.push(h);
    slope.push(h === 0 ? 0 : (points[i + 1]![1] - points[i]![1]) / h);
  }

  const tangent: number[] = [slope[0]!];
  for (let i = 1; i < n - 1; i++) {
    const a = slope[i - 1]!;
    const b = slope[i]!;
    if (a * b <= 0) {
      tangent.push(0);
    } else {
      const w1 = 2 * dx[i]! + dx[i - 1]!;
      const w2 = dx[i]! + 2 * dx[i - 1]!;
      tangent.push((w1 + w2) / (w1 / a + w2 / b));
    }
  }
  tangent.push(slope[n - 2]!);

  let d = `M${fmt(points[0]![0])} ${fmt(points[0]![1])}`;
  for (let i = 0; i < n - 1; i++) {
    const [x0, y0] = points[i]!;
    const [x1, y1] = points[i + 1]!;
    const h = dx[i]! / 3;
    d += `C${fmt(x0 + h)} ${fmt(y0 + tangent[i]! * h)} ${fmt(x1 - h)} ${fmt(y1 - tangent[i + 1]! * h)} ${fmt(x1)} ${fmt(y1)}`;
  }
  return d;
}

/** Closes a line path down to a baseline so it can be filled as an area. */
export function areaPath(line: string, points: readonly ChartPoint[], baseline: number): string {
  if (points.length === 0) return '';
  const first = points[0]!;
  const last = points[points.length - 1]!;
  return `${line}L${fmt(last[0])} ${fmt(baseline)}L${fmt(first[0])} ${fmt(baseline)}Z`;
}

/** SVG arc path for a donut segment between two angles (radians, 0 = 12 o'clock). */
export function arcPath(
  cx: number,
  cy: number,
  radius: number,
  start: number,
  end: number,
): string {
  const point = (angle: number) =>
    `${fmt(cx + Math.sin(angle) * radius)} ${fmt(cy - Math.cos(angle) * radius)}`;
  const large = end - start > Math.PI ? 1 : 0;
  return `M${point(start)}A${fmt(radius)} ${fmt(radius)} 0 ${large} 1 ${point(end)}`;
}
