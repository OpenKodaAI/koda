import { useTranslation } from 'react-i18next';
import { MascotLoader } from '@/design-system/mascots';

/** Koda gathering the board while tasks load. */
export function TasksSkeleton() {
  const { t } = useTranslation('tasks');
  return <MascotLoader variant="page" label={t('loading')} className="min-h-80" />;
}
