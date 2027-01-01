import { useTranslation } from 'react-i18next';
import { cn } from '@/shared/lib/cn';
import { runColumns } from './run-columns';

/** What the columns of the run history are. */
export function RunHeadings() {
  const { t } = useTranslation('automations');
  return (
    <div className={cn(runColumns, 'h-7 border-b border-line text-2xs text-fg-muted')}>
      <span />
      <span>{t('runs.when')}</span>
      <span>{t('runs.duration')}</span>
      <span className="hidden @md:block">{t('runs.tokens')}</span>
      <span>{t('runs.cost')}</span>
      <span>{t('runs.result')}</span>
    </div>
  );
}
