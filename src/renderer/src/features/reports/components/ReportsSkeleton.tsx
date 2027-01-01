import { useTranslation } from 'react-i18next';
import { MascotLoader } from '@/design-system/mascots';

/** Koda crunching the numbers while the report loads. */
export function ReportsSkeleton() {
  const { t } = useTranslation('reports');
  return <MascotLoader variant="page" label={t('loading')} className="min-h-80" />;
}
