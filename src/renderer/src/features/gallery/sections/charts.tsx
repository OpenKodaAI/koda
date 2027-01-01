import {
  AreaChart,
  BarChart,
  ChartLegend,
  DonutChart,
  formatShare,
  Heatmap,
  LineChart,
  Sparkline,
} from '@/design-system/charts';
import { chartSeries } from '@/design-system/tokens';
import { formatCost, formatCostTick, formatTokens } from '@/shared/lib/format';
import { Specimen } from '../components/Specimen';
import type { GallerySection } from '../section';
import { createDates } from '@/shared/lib/dates';

const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** 30 days ending Dec 10, labelled "Nov 11" … "Dec 10". */
const month = Array.from({ length: 30 }, (_, i) => {
  return createDates({ locale: 'en' }).day(new Date(2026, 10, 11 + i));
});

/** Deterministic, plausible daily wave: busy weekdays, quiet weekends, a little noise. */
const wave = (base: number, seed: number) =>
  month.map((_, i) => {
    const weekend = (i + 3) % 7 >= 5 ? 0.25 : 1;
    const noise = 0.75 + 0.5 * Math.abs(Math.sin(i * 1.7 + seed * 2.3));
    return Math.round(base * weekend * noise * 100) / 100;
  });

const providers = [
  { name: 'Anthropic', values: wave(0.42, 1), color: chartSeries[4] },
  { name: 'OpenAI', values: wave(0.31, 2), color: chartSeries[3] },
  { name: 'Google', values: wave(0.22, 3), color: chartSeries[0] },
  { name: 'Local', values: wave(0.08, 4), color: chartSeries[5] },
];
const providerTokens = [1_760_000, 1_400_000, 1_050_000, 702_000];
const providerTotals = providers.map((p) => p.values.reduce((sum, v) => sum + v, 0));
const grandTotal = providerTotals.reduce((sum, v) => sum + v, 0);

const usage = [
  { name: 'Input', values: wave(5_200_000, 5) },
  { name: 'Cached', values: wave(3_100_000, 6), color: chartSeries[5] },
  { name: 'Output', values: wave(1_400_000, 7), color: chartSeries[3] },
];

const latency = [
  { name: 'p50', values: [1.8, 1.9, 1.7, 2.1, 2.4, 1.6, 1.5] },
  { name: 'p95', values: [4.2, 4.6, 3.9, 5.4, 6.1, 3.8, 3.5] },
];

const tasks = [
  { name: 'Done', values: [12, 18, 15, 22, 19, 6, 3] },
  { name: 'Needs you', values: [3, 4, 2, 5, 6, 1, 1] },
  { name: 'Failed', values: [1, 2, 0, 3, 1, 0, 0] },
];

const agents = [
  { label: 'Nova', value: 42 },
  { label: 'Rune', value: 28 },
  { label: 'Echo', value: 16 },
  { label: 'Juno', value: 9 },
  { label: 'Other', value: 5 },
];

const activity = days.map((_, r) =>
  Array.from({ length: 24 }, (_, h) => {
    const work = h >= 9 && h <= 18 ? 0.6 : h >= 7 && h <= 22 ? 0.25 : 0.04;
    const weekend = r >= 5 ? 0.35 : 1;
    return Math.min(1, Math.max(0, work * weekend + Math.sin(r * 7 + h * 1.3) * 0.25));
  }),
);

const stats = [
  { label: 'Spend', value: formatCost(grandTotal), values: wave(1, 8), color: chartSeries[4] },
  { label: 'Tokens', value: formatTokens(4_912_000), values: wave(1, 9), color: chartSeries[0] },
  { label: 'Runs', value: '1,284', values: wave(1, 10), color: chartSeries[3] },
];

function Charts() {
  return (
    <div className="flex flex-col gap-6">
      <Specimen
        title="Daily cost by provider"
        description="Stacked BarChart with explicit series colours, a list legend with value and share, and a total in the tooltip."
        className="grid grid-cols-[240px_1fr] items-start gap-8"
      >
        <div className="flex flex-col gap-5">
          <div className="flex flex-col gap-1">
            <span className="text-3xl font-semibold text-fg tabular">{formatCost(grandTotal)}</span>
            <span className="text-xs text-fg-muted">30 days · API estimate · USD</span>
          </div>
          <ChartLegend
            layout="list"
            items={providers.map((p, i) => ({
              name: p.name,
              color: p.color,
              value: formatCost(providerTotals[i]!),
              share: `${formatShare(providerTotals[i]!, grandTotal)} of cost`,
              detail: `${formatTokens(providerTokens[i]!)} tokens`,
            }))}
          />
        </div>
        <div className="flex min-w-0 flex-col gap-3">
          <span className="text-sm font-medium text-fg">Daily cost</span>
          <BarChart
            series={providers}
            labels={month}
            stacked
            totalLabel="Total"
            height={240}
            formatValue={(n) => formatCost(n)}
            formatTick={(n) => formatCostTick(n)}
            label="Daily cost by provider over the last 30 days"
          />
        </div>
      </Specimen>
      <Specimen
        title="AreaChart stacked"
        description="Opaque bands with a crisp top line; the tooltip lists the top band first with its share."
        column
      >
        <ChartLegend items={usage} />
        <AreaChart
          series={usage}
          labels={month}
          stacked
          totalLabel="Total"
          formatValue={formatTokens}
          height={200}
          label="Tokens per day by kind"
        />
      </Specimen>
      <div className="grid grid-cols-2 gap-6">
        <Specimen title="LineChart" description="Smooth lines, faint fill with `fill`." column>
          <ChartLegend items={latency} />
          <LineChart
            series={latency}
            labels={days}
            fill
            height={180}
            formatValue={(n) => `${n.toFixed(1)}s`}
            label="Run latency per day"
          />
        </Specimen>
        <Specimen title="BarChart grouped" description="Side by side, small rounded tops." column>
          <ChartLegend items={tasks} />
          <BarChart series={tasks} labels={days} height={180} label="Tasks per day by outcome" />
        </Specimen>
      </div>
      <div className="grid grid-cols-2 gap-6">
        <Specimen
          title="AreaChart"
          description="Monochrome: first series in the foreground."
          column
        >
          <AreaChart
            series={[{ name: 'Spend', values: providers[0]!.values.slice(0, 14) }]}
            labels={month.slice(0, 14)}
            monochrome
            formatValue={(n) => formatCost(n)}
            height={160}
          />
        </Specimen>
        <Specimen title="DonutChart" description="Thick solid ring; hover shows value and share.">
          <DonutChart
            segments={agents}
            size={148}
            center={
              <>
                <span className="text-xl font-semibold tabular">100</span>
                <span className="text-xs text-fg-muted">tasks</span>
              </>
            }
            label="Tasks by agent"
          />
          <ChartLegend
            layout="list"
            items={agents.map((a) => ({
              name: a.label,
              value: String(a.value),
              share: formatShare(a.value, 100),
            }))}
            className="w-40 gap-2"
          />
          <DonutChart segments={agents.slice(0, 2)} size={64} />
        </Specimen>
      </div>
      <Specimen title="Sparkline" description="Filled by default; area={false} for a bare line.">
        <div className="grid w-full grid-cols-3 gap-4">
          {stats.map((stat) => (
            <div key={stat.label} className="flex items-end justify-between gap-3">
              <div className="flex flex-col">
                <span className="text-xs text-fg-muted">{stat.label}</span>
                <span className="text-xl font-semibold tabular">{stat.value}</span>
              </div>
              <Sparkline values={stat.values} color={stat.color} width={120} height={32} />
            </div>
          ))}
        </div>
        <Sparkline values={[3, 3, 3, 3]} color="var(--fg-muted)" area={false} />
      </Specimen>
      <Specimen
        title="Heatmap"
        description="Solid stepped cells: agent activity by weekday and hour."
      >
        <Heatmap
          rows={activity}
          rowLabels={days}
          columnLabels={Array.from({ length: 24 }, (_, h) => String(h).padStart(2, '0'))}
          cellSize={14}
          label="Agent activity by weekday and hour"
        />
        <Heatmap
          rows={[activity[0]!.slice(0, 12), activity[2]!.slice(4, 16)]}
          cellSize={10}
          color={chartSeries[0]}
        />
      </Specimen>
    </div>
  );
}

export const section: GallerySection = {
  id: 'charts',
  title: 'Charts',
  order: 60,
  Component: Charts,
};
