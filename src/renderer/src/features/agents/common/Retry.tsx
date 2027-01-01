import { useTranslation } from 'react-i18next';
import { Button } from '@/design-system/primitives';
export function Retry({ retry }: { retry: () => void }) {
  const { t } = useTranslation('agents');
  return (
    <div role="alert" className="flex items-center gap-3 text-sm text-fg-secondary">
      {t('library.unavailable')}
      <Button size="sm" onClick={retry}>
        {t('common:actions.retry')}
      </Button>
    </div>
  );
}
