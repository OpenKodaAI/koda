import type { MatchRange } from '@koda/contracts/entities/search';
import { fuzzyMatch, toRanges, type FuzzyMatch } from '../../contracts/lib/fuzzy.ts';

/** Words in another order count less than the same words in the order that was typed. */
const OUT_OF_ORDER = 0.75;

const cells = (ranges: readonly MatchRange[]): number[] =>
  ranges.flatMap(([start, end]) => Array.from({ length: end - start }, (_, i) => start + i));

/**
 * How well a title that the index found answers the query (L25 §5.1 rule 3), or undefined when it
 * does not. The index looks for each word and not for their order, so a title that has every word
 * counts whatever the order (R4720).
 */
export function titleMatch(query: string, title: string, least: number): FuzzyMatch | undefined {
  const whole = fuzzyMatch(query, title);
  if (whole && whole.score >= least) return whole;
  const words = query.split(/\s+/).filter((word) => word !== '');
  if (words.length < 2) return undefined;
  let score = 0;
  const found = new Set<number>();
  for (const word of words) {
    const match = fuzzyMatch(word, title);
    // One unbroken run: letters scattered over the title are not the word.
    if (match?.ranges.length !== 1) return undefined;
    score += match.score;
    for (const cell of cells(match.ranges)) found.add(cell);
  }
  return {
    score: Math.max(least, score * OUT_OF_ORDER),
    ranges: toRanges([...found].sort((a, b) => a - b)),
  };
}
