import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Task } from '@/domain';
import { cn } from '@/shared/lib/cn';
import type { TaskGroupId } from '../lib/tasks';
import { HomeTaskRow } from './HomeTaskRow';

export interface HomeTaskGroupProps {
  group: TaskGroupId;
  tasks: Task[];
  /** Rows shown before "Show N more". */
  limit?: number;
  /** More tasks exist than were read, so the number is a lower bound. */
  partial?: boolean;
}

/** A titled group of compact task rows; "Needs you" has an amber title. */
export function HomeTaskGroup({ group, tasks, limit = 5, partial }: HomeTaskGroupProps) {
  const { t } = useTranslation('agents');
  const [expanded, setExpanded] = useState(false);
  if (tasks.length === 0) return null;
  const visible = expanded ? tasks : tasks.slice(0, limit);
  const hidden = tasks.length - visible.length;
  const needsYou = group === 'needs-you';

  return (
    <section className={cn('flex flex-col gap-0.5')}>
      <h3
        className={cn(
          'flex items-center gap-1.5 px-2 py-1 text-2xs font-medium',
          needsYou ? 'text-warning' : 'text-fg-muted',
        )}
      >
        {t(`home.groups.${group}`)}
        <span className="tabular">{partial ? `${tasks.length}+` : tasks.length}</span>
      </h3>
      {visible.map((task) => (
        <HomeTaskRow key={task.id} task={task} />
      ))}
      {hidden > 0 || expanded ? (
        <button
          type="button"
          onClick={() => setExpanded((value) => !value)}
          className="h-control-sm self-start rounded-md px-2 text-xs text-fg-muted hover:bg-hover hover:text-fg-secondary"
        >
          {expanded ? t('common:actions.showLess') : t('home.showMore', { count: hidden })}
        </button>
      ) : null}
    </section>
  );
}
