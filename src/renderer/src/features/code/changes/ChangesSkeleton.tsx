import { useTranslation } from 'react-i18next';
import { MascotLoader } from '@/design-system/mascots';

/** Koda reading the worktree while changes load. */
export function ChangesSkeleton() {
  const { t } = useTranslation('code');
  return <MascotLoader variant="page" label={t('loading')} className="min-h-80" />;
}
