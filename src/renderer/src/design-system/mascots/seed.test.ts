import { mascotAccessories } from './catalog';
import { isMascotHue } from './color';
import { furGeometry } from './geometry';
import { hashSeed, randomMascot } from './seed';
import { mascotShapes } from './shapes';

describe('randomMascot', () => {
  it('is deterministic for a seed', () => {
    expect(randomMascot('x')).toEqual(randomMascot('x'));
    expect(hashSeed('nova')).toBe(hashSeed('nova'));
  });

  it('differs across seeds', () => {
    const specs = ['a', 'b', 'c', 'd', 'e', 'f'].map((seed) => JSON.stringify(randomMascot(seed)));
    expect(new Set(specs).size).toBeGreaterThan(3);
  });

  it('produces valid specs with exactly the four fields', () => {
    for (let i = 0; i < 80; i++) {
      const spec = randomMascot(`seed-${i}`);
      expect(Object.keys(spec).sort()).toEqual(['accessory', 'hue', 'seed', 'shape']);
      expect(spec.seed).toBe(`seed-${i}`);
      expect(mascotShapes).toContain(spec.shape);
      expect(isMascotHue(spec.hue)).toBe(true);
      expect(mascotAccessories).toContain(spec.accessory);
    }
  });

  it('dresses roughly the requested share of characters', () => {
    const dressed = (share: number) =>
      Array.from({ length: 200 }, (_, i) => randomMascot(`d-${i}`, { accessory: share })).filter(
        (spec) => spec.accessory !== 'none',
      ).length;
    expect(dressed(0)).toBe(0);
    expect(dressed(1)).toBe(200);
    expect(dressed(0.5)).toBeGreaterThan(60);
    expect(dressed(0.5)).toBeLessThan(140);
  });
});

describe('furGeometry', () => {
  it('is deterministic per seed and differs between seeds', () => {
    expect(furGeometry('cloud', 'a')).toEqual(furGeometry('cloud', 'a'));
    expect(furGeometry('cloud', 'a').front).not.toBe(furGeometry('cloud', 'b').front);
  });

  it.each(mascotShapes)('draws finite paths for %s', (shape) => {
    const fur = furGeometry(shape, shape, true);
    for (const path of Object.values(fur)) {
      expect(path.length).toBeGreaterThan(100);
      expect(path).not.toMatch(/NaN|Infinity/);
    }
  });
});
