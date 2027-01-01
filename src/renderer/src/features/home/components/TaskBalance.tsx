import { useTranslation } from 'react-i18next';
import type { TaskStatus, TaskWorkflow } from '@/domain';
import { StateGlyph } from '@/features/tasks';
import { cn } from '@/shared/lib/cn';
import { taskState, type TaskKindCounts } from '../lib/summary';

const kinds = ['needs-you', 'in-review', 'in-progress'] as const satisfies TaskStatus[];

export interface TaskBalanceProps {
  counts: TaskKindCounts;
  workflow?: TaskWorkflow;
}

/**
 * Where the work stands, as one bar: what waits on the person, what is in review and what is in
 * progress, each as long as its number. The line under it is the key to the marks of the rows.
 */
export function TaskBalance({ counts, workflow }: TaskBalanceProps) {
  const { t } = useTranslation('home');
  const parts = kinds
    .filter((kind) => counts[kind] > 0)
    .map((kind) => ({ kind, count: counts[kind], state: taskState({ status: kind }, workflow) }));
  if (parts.length === 0) return null;
  return (
    <div className="flex flex-col gap-2 pb-1.5">
      <div aria-hidden className="flex h-1.5 gap-0.5">
        {parts.map(({ kind, count, state }) => (
          <span
            key={kind}
            className={cn(
              'min-w-2 rounded-full',
              kind === 'needs-you' ? 'bg-warning' : state.hue === null && 'bg-fg-muted',
            )}
            style={{
              flexGrow: count,
              ...(kind !== 'needs-you' && state.hue !== null
                ? { backgroundColor: `oklch(0.7 0.15 ${state.hue})` }
                : {}),
            }}
          />
        ))}
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-muted">
        {parts.map(({ kind, count, state }) => (
          <li key={kind} className="flex items-center gap-1.5 whitespace-nowrap">
            <StateGlyph state={state} size={12} />
            <span className={cn(kind === 'needs-you' && 'text-fg')}>
              {t(`tasks.count.${kind}`, { count })}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
