import { useTranslation } from 'react-i18next';
import { SegmentedControl, Spinner } from '@/design-system/primitives';
import type { UsageReport } from '@/services';
import { reportRanges, type ReportRange } from '../lib/report-utils';
import { useReportsStore } from '../lib/reports-store';
import { ExportMenu } from './ExportMenu';
import { FilterMenu } from './FilterMenu';

export interface ReportsActionsProps {
  report?: UsageReport;
  pending: boolean;
}

/** Header controls: loading hint, range, filters and export. */
export function ReportsActions({ report, pending }: ReportsActionsProps) {
  const { t } = useTranslation('reports');
  const range = useReportsStore((s) => s.range);
  const setRange = useReportsStore((s) => s.setRange);

  return (
    <>
      {pending && report ? <Spinner className="mr-1 size-3.5 text-fg-muted" /> : null}
      <SegmentedControl<ReportRange>
        size="sm"
        value={range}
        onValueChange={setRange}
        options={reportRanges.map((value) => ({ value, label: t(`range.${value}`) }))}
        aria-label={t('range.label')}
      />
      <FilterMenu />
      <ExportMenu report={report} />
    </>
  );
}
