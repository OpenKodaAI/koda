import { useTranslation } from 'react-i18next';
import type { PipelineView } from '@/services/code';
import { cn } from '@/shared/lib/cn';
import type { RunHistory } from '../lib/run-history';

const tones: Record<PipelineView['status'], string> = {
  success: 'bg-success-mark',
  failure: 'bg-danger-mark',
  running: 'bg-warning-mark animate-pulse-soft',
  queued: 'bg-fg-faint',
  skipped: 'bg-fg-faint',
  cancelled: 'bg-fg-faint',
};

export interface RunBarsProps {
  history: RunHistory;
  className?: string;
}

/** The latest runs as bars, oldest first: colour is the result, height is the time it took. */
export function RunBars({ history, className }: RunBarsProps) {
  const { t } = useTranslation('code');
  if (!history.marks.length) return null;
  return (
    <span
      role="img"
      aria-label={t('pipelines.history', { count: history.marks.length })}
      className={cn('flex h-4 shrink-0 items-end gap-0.5', className)}
    >
      {history.marks.map((mark) => (
        <span
          key={mark.id}
          title={t(`checkStatus.${mark.status}`)}
          className={cn('w-1 rounded-full', tones[mark.status])}
          style={{ height: `${Math.round(mark.height * 100)}%` }}
        />
      ))}
    </span>
  );
}
