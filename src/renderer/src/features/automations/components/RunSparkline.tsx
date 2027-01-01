import { motion } from 'motion/react';
import { useTranslation } from 'react-i18next';
import type { CoreAutomationRun } from '@/services';
import { duration, ease } from '@/design-system/tokens';
import { cn } from '@/shared/lib/cn';
import { useReducedMotion } from '@/shared/preferences';
import { recentRuns } from '../lib/stats';

export interface RunSparklineProps {
  runs: CoreAutomationRun[];
  count?: number;
  className?: string;
}

const tone: Record<CoreAutomationRun['status'], string> = {
  success: 'bg-fg-muted',
  failed: 'bg-danger-mark',
  running: 'bg-warning-mark animate-pulse-soft',
  skipped: 'bg-fg-faint opacity-50',
  queued: 'bg-fg-faint',
  cancelled: 'bg-fg-faint opacity-50',
};

/**
 * The last runs as bars: neutral succeeded, red failed (the only colour), short faint skipped.
 * Oldest on the left. A wall of green says nothing; failures should stand out.
 */
export function RunSparkline({ runs, count = 14, className }: RunSparklineProps) {
  const { t } = useTranslation('automations');
  const reduced = useReducedMotion();
  const recent = recentRuns(runs, count);
  const success = recent.filter((run) => run.status === 'success').length;
  const failed = recent.filter((run) => run.status === 'failed').length;
  const empty = Array.from({ length: Math.max(0, count - recent.length) });

  return (
    <span
      role="img"
      aria-label={t('row.history', { count: recent.length, success, failed })}
      className={cn('flex h-4 items-end gap-0.5', className)}
    >
      {empty.map((_, i) => (
        <span key={`e${i}`} className="h-1 w-[3px] rounded-full bg-hover" />
      ))}
      {recent.map((run, i) => (
        <motion.span
          key={run.id}
          initial={reduced ? false : { scaleY: 0 }}
          animate={{ scaleY: 1 }}
          transition={{ duration: duration.slow, ease: ease.out, delay: reduced ? 0 : i * 0.015 }}
          className={cn(
            'w-[3px] origin-bottom rounded-full',
            run.status === 'skipped' ? 'h-1.5' : run.status === 'success' ? 'h-2/3' : 'h-full',
            tone[run.status],
          )}
        />
      ))}
    </span>
  );
}
