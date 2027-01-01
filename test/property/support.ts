import * as fc from 'fast-check';
import { expect } from 'vitest';
import { isKodaError } from '../../src/core/kernel';

/**
 * Property tests of the parsers of L28 §5.10. fast-check prints the seed and the smallest case of a
 * failure: put both into `fc.assert` to run it again.
 */

/** Cases of one property (L28 §5.10). */
export const RUNS = 1_000;

/** The promise of it has to be returned: `fc.assert` is asynchronous for every property. */
export const holds = <T>(property: fc.Property<T>, numRuns = RUNS) =>
  fc.assert(property, { numRuns });

/** Text in which the signs of a format stand far more often than chance would put them there. */
export const textWith = (signs: readonly string[], maxLength = 40) =>
  fc
    .array(
      fc.oneof(
        { weight: 3, arbitrary: fc.constantFrom(...signs) },
        { weight: 1, arbitrary: fc.string({ unit: 'binary', maxLength: 4 }) },
      ),
      { maxLength },
    )
    .map((parts) => parts.join(''));

/** Any text of a name or a line, without the signs that end it. */
export const wordWithout = (ends: RegExp, signs: readonly string[] = [' ']) =>
  textWith(signs, 6).filter((text) => text !== '' && !ends.test(text));

/** Numbers of the case for choices that a test makes on its way. They begin again when used up. */
export const choices = fc.array(fc.nat(), { minLength: 1, maxLength: 40 });
export function taker(numbers: readonly number[]): (below: number) => number {
  let at = 0;
  return (below) => (numbers[at++ % numbers.length] ?? 0) % below;
}

/** The value, or the error of the catalogue. Whatever else is thrown fails the property. */
export function answerOf<T>(work: () => T): { value: T } | { code: string } {
  try {
    return { value: work() };
  } catch (error) {
    if (!isKodaError(error)) throw error;
    return { code: error.code };
  }
}
export async function answerLater<T>(
  work: () => Promise<T>,
): Promise<{ value: T } | { code: string }> {
  try {
    return { value: await work() };
  } catch (error) {
    if (!isKodaError(error)) throw error;
    return { code: error.code };
  }
}

/** The bytes with one of them changed, cut short, or with something behind them. */
export const damaged = (bytes: Uint8Array): fc.Arbitrary<Uint8Array> =>
  fc.oneof(
    fc
      .tuple(fc.nat({ max: bytes.length - 1 }), fc.integer({ min: 1, max: 255 }))
      .map(([at, by]) => bytes.map((byte, n) => (n === at ? byte ^ by : byte))),
    fc.nat({ max: bytes.length - 1 }).map((end) => bytes.slice(0, end)),
    fc
      .uint8Array({ minLength: 1, maxLength: 40 })
      .map((more) => Uint8Array.from([...bytes, ...more])),
  );

/** The pieces of `bytes`, cut at places that nobody chose. */
export const pieces = (bytes: Uint8Array): fc.Arbitrary<Uint8Array[]> =>
  fc.uniqueArray(fc.nat({ max: bytes.length }), { maxLength: 12 }).map((cuts) => {
    const at = [0, ...cuts.sort((a, b) => a - b), bytes.length];
    return at.slice(1).map((end, n) => bytes.slice(at[n], end));
  });

export { expect, fc };
