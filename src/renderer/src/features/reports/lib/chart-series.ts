import type { ChartSeries } from '@/design-system/charts';
import { chartSeries } from '@/design-system/tokens';
import type { UsagePoint } from '@/services';
import { metricValue, type UsageMetric } from './report-utils';

type Colored = ChartSeries & { color: string };
type Words = (
  key: `usage.${'input' | 'cached' | 'output' | Exclude<UsageMetric, 'tokens'>}`,
) => string;

/** The series of "Usage over time": three kinds of token, or one amount. */
export function usageSeries(points: UsagePoint[], metric: UsageMetric, t: Words): Colored[] {
  if (metric === 'tokens')
    return [
      {
        name: t('usage.input'),
        values: points.map((p) => p.inputTokens),
        color: chartSeries[0],
      },
      {
        name: t('usage.cached'),
        values: points.map((p) => p.cachedTokens),
        color: chartSeries[5],
      },
      {
        name: t('usage.output'),
        values: points.map((p) => p.outputTokens),
        color: chartSeries[3],
      },
    ];
  const color = { billed: chartSeries[2], equivalent: chartSeries[4], requests: chartSeries[1] };
  return [
    {
      name: t(`usage.${metric}`),
      values: points.map((p) => metricValue(p, metric)),
      color: color[metric],
    },
  ];
}
