import { todayMark } from './counts';

describe('todayMark (adv-m3 #9)', () => {
  it('is empty for a day measured in full', () => {
    expect(todayMark({ unpricedRequests: 0, estimatedRequests: 0 })).toBe('');
  });
  it('marks a partial sum and estimates', () => {
    expect(todayMark({ unpricedRequests: 9, estimatedRequests: 0 })).toBe('≥');
    expect(todayMark({ unpricedRequests: 0, estimatedRequests: 2 })).toBe('~');
    expect(todayMark({ unpricedRequests: 1, estimatedRequests: 1 })).toBe('≥~');
  });
});
