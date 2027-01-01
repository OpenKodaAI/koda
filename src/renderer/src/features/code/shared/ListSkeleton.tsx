import { useTranslation } from 'react-i18next';
import { MascotLoader } from '@/design-system/mascots';

/** Koda fetching a list (pull requests, issues, pipelines). */
export function ListSkeleton() {
  const { t } = useTranslation('code');
  return <MascotLoader variant="page" label={t('loading')} className="min-h-80" />;
}
