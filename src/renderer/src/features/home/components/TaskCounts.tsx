import { useTranslation } from 'react-i18next';
import type { TaskStatus, TaskWorkflow } from '@/domain';
import { Tooltip } from '@/design-system/primitives';
import { StateGlyph } from '@/features/tasks';
import { taskState, type TaskKindCounts } from '../lib/summary';

const kinds = ['needs-you', 'in-review', 'in-progress'] as const satisfies TaskStatus[];

export interface TaskCountsProps {
  counts: TaskKindCounts;
  workflow?: TaskWorkflow;
}

/** Where the work stands, as the marks of the rows and a number each: `? 2  ◕ 4  ◑ 3`. */
export function TaskCounts({ counts, workflow }: TaskCountsProps) {
  const { t } = useTranslation('home');
  const shown = kinds.filter((kind) => counts[kind] > 0);
  if (shown.length === 0) return null;
  return (
    <ul className="flex items-center gap-3 text-sm text-fg-muted tabular">
      {shown.map((kind) => {
        const text = t(`tasks.count.${kind}`, { count: counts[kind] });
        return (
          <Tooltip key={kind} content={text}>
            <li className="flex items-center gap-1.5">
              <StateGlyph state={taskState({ status: kind }, workflow)} size={14} />
              <span aria-hidden>{counts[kind]}</span>
              <span className="sr-only">{text}</span>
            </li>
          </Tooltip>
        );
      })}
    </ul>
  );
}
