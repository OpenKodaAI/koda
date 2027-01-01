import { describe, expect, it } from 'vitest';
import { queryLength } from './query-text';
import { titleMatch } from './title-match';

const match = (query: string, title: string) => titleMatch(query, title, queryLength(query));
const shown = (query: string, title: string) =>
  match(query, title)?.ranges.map(([start, end]) => title.slice(start, end));

describe('L25 §5.1 rule 3: the words of a title', () => {
  it('find it in any order', () => {
    const title = 'Pay button ignores first tap on Safari';
    expect(shown('pay saf', title)).toEqual(['Pay', 'Saf']);
    expect(shown('safari pay', title)).toEqual(['Pay', 'Safari']);
    expect(shown('acao nova', 'Nova ação')).toEqual(['Nova', 'ação']);
  });

  it('count less in another order than in the order that was typed', () => {
    const typed = match('fix login', 'Fix login');
    const other = match('login fix', 'Fix login');
    expect(other?.score).toBeGreaterThanOrEqual(queryLength('login fix'));
    expect(other?.score ?? 0).toBeLessThan(typed?.score ?? 0);
  });

  it('do not match a title that lacks one of them', () => {
    expect(match('safari cart', 'Pay button on Safari')).toBeUndefined();
    expect(match('zebra', 'Pay button on Safari')).toBeUndefined();
  });
});
