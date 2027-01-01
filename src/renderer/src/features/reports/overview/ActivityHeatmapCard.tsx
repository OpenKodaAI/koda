import { useTranslation } from 'react-i18next';
import { Heatmap, useElementSize } from '@/design-system/charts';
import { hueColor } from '@/design-system/mascots';
import { Card, CardBody, CardDescription, CardHeader, CardTitle } from '@/design-system/primitives';
import { useDates } from '@/shared/preferences';
import { useFormatters } from '../lib/use-formatters';

export interface ActivityHeatmapCardProps {
  rows: number[][];
}

/** Weekdays (Monday first) × hours, so busy hours of the team stand out. */
export function ActivityHeatmapCard({ rows }: ActivityHeatmapCardProps) {
  const { t } = useTranslation('reports');
  const f = useFormatters();
  const [ref, { width }] = useElementSize<HTMLDivElement>();

  // The Core counted in the zone of the person, so a row is a weekday and a column is an hour.
  const plain = useDates().in('UTC');
  // 2024-01-01 was a Monday.
  const rowLabels = Array.from({ length: 7 }, (_, i) =>
    plain.words(Date.UTC(2024, 0, 1 + i), { weekday: 'short' }),
  );
  const hour = (h: number) => plain.hour(Date.UTC(2024, 0, 1, h));
  // Label every sixth hour so the axis stays readable at any width.
  const columnLabels = Array.from({ length: 24 }, (_, h) => (h % 6 === 0 ? hour(h) : ''));
  const labelWidth = Math.max(...rowLabels.map((l) => l.length)) * 6.4 + 8;
  // Cell + quarter-cell gap per column, filling the card.
  const cell = Math.max(8, Math.min(20, Math.floor(((width - labelWidth) / 24) * 0.8)));

  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>{t('overview.activity')}</CardTitle>
          <CardDescription>{t('overview.activityHint')}</CardDescription>
        </div>
      </CardHeader>
      <CardBody>
        <div ref={ref} className="w-full overflow-hidden">
          {width > 0 ? (
            <Heatmap
              rows={rows}
              rowLabels={rowLabels}
              columnLabels={columnLabels}
              cellSize={cell}
              hue={245}
              formatValue={(v, _row, column) =>
                `${hour(column)} · ${t('overview.activityValue', { value: f.percent(v) })}`
              }
              label={t('overview.activity')}
            />
          ) : null}
        </div>
        <div className="mt-3 flex items-center justify-end gap-1.5 text-2xs text-fg-muted">
          <span>{t('overview.less')}</span>
          {[0.1, 0.35, 0.6, 0.85, 1].map((v) => (
            <span
              key={v}
              className="size-2.5 rounded-xs"
              style={{ background: hueColor(245, { l: 0.7, c: 0.15 }), opacity: 0.18 + v * 0.82 }}
            />
          ))}
          <span>{t('overview.more')}</span>
        </div>
      </CardBody>
    </Card>
  );
}
