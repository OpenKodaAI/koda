import { useTranslation } from 'react-i18next';
import { Mascot } from '@/design-system/mascots';
import { Button, EmptyState } from '@/design-system/primitives';
import { activeFilterCount } from '../lib/report-utils';
import { useReportsStore } from '../lib/reports-store';

/** No usage in the selected range (or for the selected filters). */
export function ReportsEmpty() {
  const { t } = useTranslation('reports');
  const filters = useReportsStore((s) => s.filters);
  const clearFilters = useReportsStore((s) => s.clearFilters);
  const setRange = useReportsStore((s) => s.setRange);
  const filtered = activeFilterCount(filters) > 0;

  return (
    <EmptyState
      className="py-24"
      icon={
        <Mascot
          spec={{ seed: 'reports-empty', shape: 'circle', hue: 'sky', accessory: 'none' }}
          mood="idle"
          size="xl"
        />
      }
      title={t('empty.title')}
      description={filtered ? t('empty.filtered') : t('empty.hint')}
      action={
        filtered ? (
          <Button variant="primary" onClick={clearFilters}>
            {t('filters.clear')}
          </Button>
        ) : (
          <Button variant="primary" onClick={() => setRange('90d')}>
            {t('empty.widen')}
          </Button>
        )
      }
    />
  );
}
