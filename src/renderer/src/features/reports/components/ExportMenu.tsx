import { Download, FileSpreadsheet, Image } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useDates } from '@/shared/preferences';
import { Button, Menu, MenuItem, toast } from '@/design-system/primitives';
import { readBlob, runCommand, useDataLayer, type UsageReport } from '@/services';
import { pictureBlob } from '../lib/chart-png';
import { usageSeries } from '../lib/chart-series';
import { download } from '@/shared/lib/download';
import { pointLabel } from '../lib/report-utils';
import { useReportsStore } from '../lib/reports-store';
import { useFormatters } from '../lib/use-formatters';

export interface ExportMenuProps {
  report?: UsageReport;
}

/** One line for each call as CSV, from the Core, or a picture of the chart on screen. */
export function ExportMenu({ report }: ExportMenuProps) {
  const { t } = useTranslation('reports');
  const dates = useDates();
  const f = useFormatters();
  const layer = useDataLayer();
  const range = useReportsStore((s) => s.range);
  const filters = useReportsStore((s) => s.filters);
  const metric = useReportsStore((s) => s.metric);
  const file = `koda-usage-${range}`;
  const failed = () => toast({ title: t('export.failed'), tone: 'danger' });

  const csv = async () => {
    // A refused command says why in its own toast.
    const made = await runCommand('reports.export', { range, ...filters, format: 'csv' }).catch(
      () => undefined,
    );
    if (!made) return;
    try {
      download(`${file}.csv`, await readBlob(layer, { blobId: made.blobId }));
    } catch {
      return failed();
    }
    toast({
      title: t('export.done', { file: `${file}.csv` }),
      description: made.truncated ? t('export.truncated') : t('export.rows', { count: made.rows }),
      tone: made.truncated ? 'warning' : 'success',
    });
  };

  const png = async (data: UsageReport) => {
    try {
      const picture = await pictureBlob({
        title: `${t('usage.title')} · ${t(`usage.metric.${metric}`)} · ${t(`range.${range}`)}`,
        labels: data.series.map((point) => pointLabel(point.date, range, dates)),
        series: usageSeries(data.series, metric, t),
        format: f.metric(metric),
      });
      download(`${file}.png`, picture);
      toast({ title: t('export.done', { file: `${file}.png` }), tone: 'success' });
    } catch {
      failed();
    }
  };

  return (
    <Menu
      align="end"
      trigger={
        <Button
          size="sm"
          variant="secondary"
          disabled={!report}
          icon={<Download strokeWidth={1.75} className="size-4" />}
        >
          <span className="sr-only @3xl/reports:not-sr-only">{t('common:actions.export')}</span>
        </Button>
      }
    >
      <MenuItem
        icon={<FileSpreadsheet strokeWidth={1.75} className="size-4" />}
        onSelect={() => void csv()}
      >
        {t('export.csv')}
      </MenuItem>
      <MenuItem
        icon={<Image strokeWidth={1.75} className="size-4" />}
        onSelect={() => report && void png(report)}
      >
        {t('export.png')}
      </MenuItem>
    </Menu>
  );
}
