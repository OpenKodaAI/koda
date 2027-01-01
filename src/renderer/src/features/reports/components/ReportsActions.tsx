import { useTranslation } from 'react-i18next';
import { SegmentedControl, Spinner } from '@/design-system/primitives';
import type { UsageReport } from '@/services';
import { usePageBar } from '@/shared/layout';
import { reportRanges, type ReportRange } from '../lib/report-utils';
import { useReportsStore } from '../lib/reports-store';
import { ExportMenu } from './ExportMenu';
import { FilterMenu } from './FilterMenu';

export interface ReportsActionsProps {
  report?: UsageReport;
  pending: boolean;
}

/** The days that the report is about. */
export function ReportsRange({ fullWidth = false }: { fullWidth?: boolean }) {
  const { t } = useTranslation('reports');
  const range = useReportsStore((s) => s.range);
  const setRange = useReportsStore((s) => s.setRange);
  return (
    <SegmentedControl<ReportRange>
      size="sm"
      fullWidth={fullWidth}
      value={range}
      onValueChange={setRange}
      options={reportRanges.map((value) => ({ value, label: t(`range.${value}`) }))}
      aria-label={t('range.label')}
    />
  );
}

/** Header controls: loading hint, range, filters and export. A phone has the range under the bar. */
export function ReportsActions({ report, pending }: ReportsActionsProps) {
  const phone = usePageBar() !== null;
  return (
    <>
      {pending && report ? <Spinner className="mr-1 size-3.5 text-fg-muted" /> : null}
      {phone ? null : <ReportsRange />}
      <FilterMenu />
      <ExportMenu report={report} />
    </>
  );
}
