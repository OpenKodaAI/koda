import { createDates } from '@/shared/lib/dates';
import type { UsagePoint, UsageReport } from '@/services';
import {
  activeFilterCount,
  defaultBasis,
  hasBothMoney,
  metricValue,
  pointLabel,
  shareOf,
  sortable,
  sparkValues,
} from './report-utils';

const point = (over: Partial<UsagePoint> = {}) =>
  ({
    date: '2026-11-11T00:00:00.000-03:00',
    inputTokens: 70,
    outputTokens: 20,
    cachedTokens: 10,
    requests: 4,
    billedUsd: 1.5,
    equivalentUsd: null,
    ...over,
  }) as UsagePoint;
const totals = (billedUsd: number | null, equivalentUsd: number | null) =>
  ({ totals: { billedUsd, equivalentUsd } }) as UsageReport;

describe('report-utils', () => {
  it('reads one metric and never adds the two kinds of money', () => {
    expect(metricValue(point(), 'tokens')).toBe(100);
    expect(metricValue(point(), 'requests')).toBe(4);
    expect(metricValue(point(), 'billed')).toBe(1.5);
    expect(metricValue(point(), 'equivalent')).toBeNull();
    const row = { share: { tokens: 0.1, billed: 0.2, equivalent: 0.3 } };
    expect(shareOf(row, 'billed')).toBe(0.2);
    expect(shareOf(row, 'requests')).toBe(0.1);
  });

  it('starts with the API price only where nothing is billed', () => {
    expect(defaultBasis(totals(0, 12))).toBe('equivalent');
    expect(defaultBasis(totals(0, null))).toBe('equivalent');
    expect(defaultBasis(totals(null, 12))).toBe('billed');
    expect(defaultBasis(totals(0, 0))).toBe('billed');
    expect(hasBothMoney(totals(3, 12))).toBe(true);
    expect(hasBothMoney(totals(3, 0))).toBe(false);
  });

  it('counts filters, shortens labels and sorts unknown amounts last', () => {
    expect(activeFilterCount({})).toBe(0);
    expect(activeFilterCount({ projectId: 'none' })).toBe(1);
    expect(pointLabel('2026-11-11T12:00:00.000Z', '30d', createDates({ locale: 'en' }))).toBe(
      'Nov 11',
    );
    expect(pointLabel('2026-11-11T12:00:00.000Z', '30d', createDates({ locale: 'pt-BR' }))).toBe(
      '11 nov.',
    );
    expect([0, null, 2].map(sortable)).toEqual([0, -1, 2]);
  });

  it('sums the points of a sparkline without losing any', () => {
    const series = Array.from({ length: 30 }, () => point());
    const values = sparkValues(series, (p) => p.requests);
    expect(values).toHaveLength(14);
    expect(values.reduce((sum, value) => sum + value, 0)).toBe(120);
  });
});
