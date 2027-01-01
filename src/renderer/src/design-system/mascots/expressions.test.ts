import { expressionNames, expressions, isValidEye } from './expressions';
import { mascotMoods, performances } from './performances';
import { seededRandom } from './seed';

describe('expressions', () => {
  it('has at least fourteen named expressions', () => {
    expect(expressionNames.length).toBeGreaterThanOrEqual(14);
  });

  it.each(expressionNames)('%s has two drawable eyes, left of right', (name) => {
    const [left, right] = expressions[name];
    expect(isValidEye(left)).toBe(true);
    expect(isValidEye(right)).toBe(true);
    expect(left.x).toBeLessThan(right.x);
  });
});

describe('performances', () => {
  it('covers every mood', () => {
    for (const mood of mascotMoods) expect(performances[mood]).toBeDefined();
  });

  it.each(mascotMoods)('%s rests on a known expression and plays valid beats', (mood) => {
    const performance = performances[mood];
    expect(expressionNames).toContain(performance.rest);
    const random = seededRandom(mood);
    for (let round = 0; round < 25; round++) {
      const steps = performance.next(random);
      expect(steps.length).toBeGreaterThan(0);
      for (const step of steps) {
        expect(step.hold).toBeGreaterThan(0);
        expect(step.eyes.every(isValidEye)).toBe(true);
      }
    }
  });

  it('is deterministic for a seed', () => {
    const play = () => performances.idle.next(seededRandom('nova:eyes'));
    expect(play()).toEqual(play());
  });
});
