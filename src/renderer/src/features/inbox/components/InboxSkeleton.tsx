import { useTranslation } from 'react-i18next';
import { MascotLoader } from '@/design-system/mascots';

/** Koda sorting the inbox while it loads. */
export function InboxSkeleton() {
  const { t } = useTranslation('inbox');
  return <MascotLoader variant="page" label={t('loading')} className="min-h-80 flex-1" />;
}
