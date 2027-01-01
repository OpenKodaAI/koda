import { arcPath, linearScale, linePath, monotonePath, niceTicks } from './scale';

describe('niceTicks', () => {
  it('produces round steps covering the range', () => {
    expect(niceTicks(0, 100, 4)).toEqual([0, 20, 40, 60, 80, 100]);
    expect(niceTicks(0, 87, 4)).toEqual([0, 20, 40, 60, 80, 100]);
    expect(niceTicks(0, 0.9, 2)).toEqual([0, 0.5, 1]);
    expect(niceTicks(0, 410_000, 4)).toEqual([0, 100_000, 200_000, 300_000, 400_000, 500_000]);
  });

  it('handles negative and flat ranges', () => {
    expect(niceTicks(-10, 10, 4)).toEqual([-10, -5, 0, 5, 10]);
    expect(niceTicks(0, 0)).toEqual([0, 1]);
    const flat = niceTicks(5, 5);
    expect(flat[0]).toBeLessThanOrEqual(5);
    expect(flat[flat.length - 1]).toBeGreaterThanOrEqual(5);
  });

  it('avoids floating point dust', () => {
    for (const tick of niceTicks(0, 0.7, 7)) expect(String(tick).length).toBeLessThan(6);
  });
});

describe('linearScale', () => {
  it('maps domain to range, including inverted ranges', () => {
    const y = linearScale([0, 100], [200, 0]);
    expect(y(0)).toBe(200);
    expect(y(50)).toBe(100);
    expect(y(100)).toBe(0);
  });

  it('maps degenerate domains to the range start', () => {
    expect(linearScale([3, 3], [10, 20])(3)).toBe(10);
  });
});

describe('paths', () => {
  it('draws straight lines for fewer than three points', () => {
    expect(
      linePath([
        [0, 0],
        [10, 5],
      ]),
    ).toBe('M0 0L10 5');
    expect(
      monotonePath([
        [0, 0],
        [10, 5],
      ]),
    ).toBe('M0 0L10 5');
  });

  it('draws one cubic per segment that passes through every point', () => {
    const d = monotonePath([
      [0, 10],
      [10, 0],
      [20, 10],
      [30, 10],
    ]);
    expect(d.startsWith('M0 10')).toBe(true);
    expect(d.match(/C/g)).toHaveLength(3);
    expect(d).toContain(' 10 0C');
    expect(d.endsWith('30 10')).toBe(true);
  });

  it('does not overshoot on flat segments', () => {
    const d = monotonePath([
      [0, 0],
      [10, 10],
      [20, 10],
      [30, 0],
    ]);
    const ys = [...d.matchAll(/(-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?)/g)].map((m) => Number(m[2]));
    expect(Math.max(...ys)).toBeLessThanOrEqual(10);
  });

  it('draws arcs clockwise from 12 o’clock', () => {
    expect(arcPath(10, 10, 5, 0, Math.PI / 2)).toBe('M10 5A5 5 0 0 1 15 10');
  });
});
