import { useTranslation } from 'react-i18next';
import { MascotLoader } from '@/design-system/mascots';

/** Koda gathering automations while they load. */
export function AutomationsSkeleton() {
  const { t } = useTranslation('automations');
  return <MascotLoader variant="page" label={t('loading')} className="min-h-80" />;
}
