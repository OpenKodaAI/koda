import { CalendarClock } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Task } from '@/domain';
import { Tooltip } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { useDates } from '@/shared/preferences';
import { daysBetween } from '../lib/due-day';
import { closedStatuses } from '../lib/meta';

export interface DueDateProps {
  task: Pick<Task, 'dueAt' | 'status'>;
  className?: string;
}

/** Compact due date: "Today", "Tomorrow" or "Dec 12"; red once its day is over. */
export function DueDate({ task, className }: DueDateProps) {
  const { t } = useTranslation('tasks');
  const dates = useDates();
  const day = task.dueAt ? dates.dayKey(task.dueAt) : undefined;
  const today = dates.dayKey(new Date());
  if (!day || !today) return null;
  const diff = daysBetween(today, day);
  const overdue = diff < 0 && !closedStatuses.has(task.status);
  // The day itself, whatever the zone is.
  const plain = dates.in('UTC');
  const text =
    diff === 0
      ? t('due.today')
      : diff === 1
        ? t('due.tomorrow')
        : diff === -1
          ? t('due.yesterday')
          : plain.day(day);
  const full = plain.date(day);
  return (
    <Tooltip content={overdue ? t('due.overdueOn', { date: full }) : t('due.on', { date: full })}>
      <span
        className={cn(
          'inline-flex shrink-0 items-center gap-1 text-xs tabular',
          overdue ? 'font-medium text-danger' : 'text-fg-muted',
          className,
        )}
      >
        <CalendarClock strokeWidth={1.75} className="size-3.5" aria-hidden />
        {text}
      </span>
    </Tooltip>
  );
}
