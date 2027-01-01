import { chartValueFormatter, seriesTotals } from './chart-format';

describe('chartValueFormatter', () => {
  it('formats by kind', () => {
    expect(chartValueFormatter({ format: 'percent' })(17.34)).toBe('17.3%');
    expect(chartValueFormatter({ unit: 'ms' })(1200)).toBe('1,200ms');
    expect(chartValueFormatter({ format: 'currency' })(12.5)).toContain('12.50');
  });
});

describe('seriesTotals', () => {
  it('sums each series and the whole', () => {
    expect(seriesTotals([{ values: [1, 2] }, { values: [3] }])).toEqual({
      totals: [3, 3],
      total: 6,
    });
  });
});
