import { motion } from 'motion/react';
import { stagger, listItem, useVariants } from '@/design-system/motion';
import type { UsageReport } from '@/services';
import { defaultBasis } from '../lib/report-utils';
import { useReportsStore } from '../lib/reports-store';
import type { Names } from '../lib/use-names';
import { ActivityHeatmapCard } from './ActivityHeatmapCard';
import { BudgetCard } from './BudgetCard';
import { CostByAgentCard } from './CostByAgentCard';
import { CostByModelCard } from './CostByModelCard';
import { ProviderPlansCard } from './ProviderPlansCard';
import { SpendCard } from './SpendCard';
import { StatRow } from './StatRow';
import { UsageChartCard } from './UsageChartCard';

const sections = stagger({ step: 0.04 });

export interface OverviewTabProps {
  report: UsageReport;
  names: Names;
}

/**
 * Plans vs API per provider, spend by provider per day, headline stats, the usage chart, cost
 * breakdowns, activity heatmap and budget.
 */
export function OverviewTab({ report, names }: OverviewTabProps) {
  // Another range or filter replays the entrance; a call that finishes only moves the numbers.
  const filters = useReportsStore((s) => s.filters);
  const animationKey = [report.range, ...Object.values(filters)].join();
  const chosen = useReportsStore((s) => s.basis);
  const basis = chosen ?? defaultBasis(report);
  const container = useVariants(sections);
  const item = useVariants(listItem);

  return (
    <motion.div
      className="@container flex flex-col gap-4"
      variants={container}
      initial="hidden"
      animate="visible"
    >
      <motion.div variants={item}>
        <ProviderPlansCard rows={report.byProvider} totals={report.totals} names={names} />
      </motion.div>
      <motion.div variants={item}>
        <SpendCard report={report} basis={basis} names={names} animationKey={animationKey} />
      </motion.div>
      <motion.div variants={item}>
        <StatRow report={report} animationKey={animationKey} />
      </motion.div>
      <motion.div variants={item}>
        <UsageChartCard report={report} animationKey={animationKey} />
      </motion.div>
      <motion.div variants={item} className="grid gap-4 @4xl:grid-cols-2">
        <CostByModelCard
          rows={report.byModel}
          totals={report.totals}
          basis={basis}
          names={names}
          animationKey={animationKey}
        />
        <CostByAgentCard
          rows={report.byAgent}
          basis={basis}
          names={names}
          animationKey={animationKey}
        />
      </motion.div>
      <motion.div
        variants={item}
        className="grid gap-4 @4xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]"
      >
        <ActivityHeatmapCard rows={report.activityHeatmap} />
        <BudgetCard budget={report.budget} />
      </motion.div>
    </motion.div>
  );
}
