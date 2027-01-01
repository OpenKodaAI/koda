import { TriangleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ON_THIS_COMPUTER, type CoreAutomation } from '@/services';
import { cn } from '@/shared/lib/cn';

export interface PausedNoteProps {
  automation: Pick<CoreAutomation, 'enabled' | 'pausedReason'>;
  className?: string;
}

/** Why Koda turned an automation off by itself, and what brings it back (L18 §4.1). */
export function PausedNote({ automation, className }: PausedNoteProps) {
  const { t } = useTranslation('automations');
  const { enabled, pausedReason: reason } = automation;
  if (enabled || !reason || reason === 'user') return null;
  return (
    <div
      role="status"
      className={cn(
        'flex items-start gap-2 rounded-lg border border-line bg-surface px-3 py-2.5 text-sm',
        className,
      )}
    >
      <TriangleAlert
        strokeWidth={1.75}
        aria-hidden
        className="mt-0.5 size-4 shrink-0 text-warning"
      />
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="font-medium text-fg">{t(`paused.${reason}.title`)}</span>
        <span className="text-xs text-fg-muted">
          {t(reason === 'import' && !ON_THIS_COMPUTER ? 'localOnly' : `paused.${reason}.hint`)}
        </span>
      </div>
    </div>
  );
}
