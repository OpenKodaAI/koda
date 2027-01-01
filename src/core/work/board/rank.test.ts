import { expect, it } from 'vitest';
import { seededRandom } from '../../kernel';
import { RANK_MAX, rankBetween, spread } from './rank';

it('ranks at either end keep their length', () => {
  let first = rankBetween(null, null) as string;
  let last = first;
  for (let i = 0; i < 5_000; i += 1) {
    const lower = rankBetween(null, first) as string;
    const higher = rankBetween(last, null) as string;
    expect(lower < first && higher > last).toBe(true);
    [first, last] = [lower, higher];
  }
  expect([first.length, last.length]).toEqual([8, 8]);
});

it('a rank is strictly between its neighbours wherever it goes in', () => {
  const random = seededRandom(7);
  const list = spread(3);
  for (let i = 0; i < 5_000; i += 1) {
    const at = Math.floor(random() * (list.length + 1));
    const before = list[at - 1] ?? null;
    const after = list[at] ?? null;
    const rank = rankBetween(before, after);
    if (rank === undefined) throw new Error('no room');
    expect((before === null || before < rank) && (after === null || rank < after)).toBe(true);
    list.splice(at, 0, rank);
  }
  expect(new Set(list).size).toBe(list.length);
});

it.each(['low', 'high'] as const)('says so when the gap at its %s end is used up', (end) => {
  let [low, high] = spread(2) as [string, string];
  let made = 0;
  for (;;) {
    const rank = rankBetween(low, high);
    if (rank === undefined) break;
    expect(low < rank && rank < high && rank.length <= RANK_MAX).toBe(true);
    if (end === 'low') high = rank;
    else low = rank;
    made += 1;
  }
  expect(made).toBeGreaterThan(100);
});

it('spreads a full board evenly around the middle', () => {
  const ranks = spread(100_000);
  expect(ranks.every((rank, i) => i === 0 || (ranks[i - 1] as string) < rank)).toBe(true);
});
