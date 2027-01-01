import { useTranslation } from 'react-i18next';
import { useDates } from '@/shared/preferences';
import type { Agent, Task } from '@/domain';
import { usePageBar } from '@/shared/layout';
import { cn } from '@/shared/lib/cn';
import { AssigneeAvatar } from './AssigneeAvatar';
import { LabelTags } from './LabelTags';
import { useStateName } from '../lib/use-state-name';
import { stateOf } from '../lib/workflow';
import { useStates } from '../store/use-team-workflow';
import { PriorityIcon } from './PriorityIcon';
import { PullGlyph } from './PullGlyph';
import { StateGlyph } from './StateGlyph';

export interface TaskListRowProps {
  task: Task;
  agent: Agent | undefined;
  selected: boolean;
  onOpen: () => void;
  /** "Needs you" pill after the title; redundant when rows are grouped by status. */
  statusBadge?: boolean;
}

/** Grid used by the list header and rows, so columns line up. */
export const listGrid =
  'grid grid-cols-[16px_64px_minmax(0,1fr)_24px_16px_40px] items-center gap-3 @2xl:grid-cols-[16px_64px_minmax(0,1fr)_120px_96px_84px] @4xl:grid-cols-[16px_64px_minmax(0,1fr)_minmax(0,180px)_120px_96px_84px]';

/** Two lines on a phone: the whole title, and under it what is small. No columns to line up. */
function PhoneRow({ task, agent, selected, onOpen, statusBadge = true }: TaskListRowProps) {
  const { t } = useTranslation('tasks');
  const dates = useDates();
  const nameOf = useStateName();
  const state = stateOf(task, useStates());
  const closed = state.category === 'cancelled';
  return (
    <button
      type="button"
      onClick={onOpen}
      data-task-id={task.id}
      aria-current={selected ? 'true' : undefined}
      className="flex w-full items-start gap-3 rounded-xl px-3 py-2.5 text-left outline-none [contain-intrinsic-size:auto_64px] [content-visibility:auto] focus-visible:bg-hover active:bg-active"
    >
      <span className="flex h-5.5 items-center">
        <StateGlyph state={state} label={nameOf(state)} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span
          className={cn(
            'line-clamp-2 text-base leading-snug',
            closed ? 'text-fg-muted line-through decoration-fg-faint' : 'text-fg',
          )}
        >
          {task.title}
        </span>
        <span className="flex items-center gap-2 text-xs text-fg-muted tabular">
          <PriorityIcon priority={task.priority} />
          {task.key}
          <span>{dates.relative(task.updatedAt, new Date())}</span>
          {task.status === 'needs-you' && statusBadge ? (
            <span className="text-warning">{t('status.needs-you')}</span>
          ) : null}
        </span>
      </span>
      {agent ? <AssigneeAvatar agent={agent} size="md" tooltip={false} /> : null}
    </button>
  );
}

/** One task of the list. */
export function TaskListRow(props: TaskListRowProps) {
  return usePageBar() ? <PhoneRow {...props} /> : <TableRow {...props} />;
}

/** 40px row: status, key, title, labels, assignee, priority, updated. Narrow lists keep only the icons. */
function TableRow({ task, agent, selected, onOpen, statusBadge = true }: TaskListRowProps) {
  const { t } = useTranslation('tasks');
  const dates = useDates();
  const nameOf = useStateName();
  const state = stateOf(task, useStates());
  const closed = state.category === 'cancelled';
  const pull = task.development?.pull;
  return (
    <button
      type="button"
      onClick={onOpen}
      data-task-id={task.id}
      aria-current={selected ? 'true' : undefined}
      className={cn(
        listGrid,
        'h-10 w-full rounded-xl px-3 text-left text-sm outline-none [contain-intrinsic-size:auto_40px] [content-visibility:auto]',
        'transition-colors duration-(--duration-fast) hover:bg-hover focus-visible:bg-hover',
        'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
        selected && 'bg-selected',
        closed && 'text-fg-muted',
      )}
    >
      <StateGlyph state={state} label={nameOf(state)} />
      <span className="truncate font-mono text-xs text-fg-muted">{task.key}</span>
      <span className="flex min-w-0 items-center gap-2">
        <span
          className={cn(
            'truncate',
            'text-base',
            closed ? 'line-through decoration-fg-faint' : 'text-fg',
          )}
        >
          {task.title}
        </span>
        {pull ? <PullGlyph pull={pull} label={t(`pull.stage.${pull.stage}`)} /> : null}
        {task.status === 'needs-you' && statusBadge ? (
          <span className="shrink-0 text-sm text-warning">{t('status.needs-you')}</span>
        ) : null}
      </span>
      <LabelTags
        labels={task.labels}
        max={2}
        className="hidden flex-nowrap overflow-hidden @4xl:flex"
      />
      <span className="flex min-w-0 items-center gap-1.5 text-sm text-fg-muted">
        <AssigneeAvatar agent={agent} size="sm" tooltip={false} ringClassName="ring-canvas" />
        <span className="sr-only truncate @2xl:not-sr-only @2xl:whitespace-nowrap">
          {agent?.name ?? t('unassigned')}
        </span>
      </span>
      <span className="flex items-center gap-1.5 text-sm text-fg-muted">
        <PriorityIcon priority={task.priority} />
        <span className="sr-only truncate @2xl:not-sr-only @2xl:whitespace-nowrap">
          {t(`priority.${task.priority}`)}
        </span>
      </span>
      <span className="text-right text-sm whitespace-nowrap text-fg-muted tabular">
        {dates.relative(task.updatedAt, new Date())}
      </span>
    </button>
  );
}
