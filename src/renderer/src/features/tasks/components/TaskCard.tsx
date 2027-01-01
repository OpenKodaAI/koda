import { GitPullRequest, ListChecks } from 'lucide-react';
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { Agent, Task } from '@/domain';
import { cn } from '@/shared/lib/cn';
import { subtaskProgress } from '../lib/meta';
import { waitingText } from '../lib/waiting';
import { AssigneeAvatar } from './AssigneeAvatar';
import { DueDate } from './DueDate';
import { LabelTags } from './LabelTags';
import { PriorityIcon } from './PriorityIcon';
import { PullGlyph } from './PullGlyph';
import { TaskCardMenu } from './TaskCardMenu';

export interface TaskCardProps {
  task: Task;
  agent: Agent | undefined;
  onOpen: () => void;
  onPointerDown?: (event: ReactPointerEvent<HTMLElement>) => void;
  /** Alt/⌥ + arrows: keyboard alternative to dragging. */
  onKeyDown?: (event: ReactKeyboardEvent<HTMLButtonElement>) => void;
  /** Id of the text describing those keys, for screen readers. */
  keyboardHintId?: string;
  /** Rendered as the floating copy under the pointer. */
  lifted?: boolean;
  className?: string;
}

/**
 * Board card: key + priority, title, labels, then assignee, subtasks, an open pull request and
 * the due date. What the agent is waiting on sits in a neutral well; the column already says
 * "Needs you", so the card stays uncoloured.
 */
export function TaskCard({
  task,
  agent,
  onOpen,
  onPointerDown,
  onKeyDown,
  keyboardHintId,
  lifted,
  className,
}: TaskCardProps) {
  const { t } = useTranslation('tasks');
  const progress = subtaskProgress(task);
  const pull = task.development?.pull;
  const hasPullLink = !pull && task.links.some((link) => link.kind === 'pull-request');

  return (
    <article
      data-task-card
      data-task-id={task.id}
      onPointerDown={onPointerDown}
      className={cn(
        'group relative flex touch-none flex-col gap-2 rounded-lg border border-line bg-surface p-3 select-none',
        'transition-[border-color,background-color] duration-(--duration-fast) ease-out',
        lifted
          ? 'cursor-grabbing border-line-strong shadow-lg'
          : 'cursor-grab hover:border-line-strong',
        className,
      )}
    >
      <div className="flex h-5 items-center gap-2">
        <span className="font-mono text-2xs text-fg-muted">{task.key}</span>
        <PriorityIcon priority={task.priority} label={t(`priority.${task.priority}`)} />
        <span className="flex-1" />
        {lifted ? null : (
          <TaskCardMenu
            task={task}
            onOpen={onOpen}
            className="-mr-1.5 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100"
          />
        )}
      </div>

      <h3 className="line-clamp-2 text-sm leading-5 font-medium text-fg">
        <button
          type="button"
          data-card-title
          aria-describedby={keyboardHintId}
          onClick={onOpen}
          onKeyDown={onKeyDown}
          className="text-left outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:outline-2 focus-visible:after:outline-ring"
        >
          {task.title}
        </button>
      </h3>

      <LabelTags labels={task.labels} max={2} />

      {task.status === 'needs-you' && task.waitingReason ? (
        <p className="rounded-md bg-inset px-2 py-1.5 text-xs leading-4.5 text-fg-secondary">
          <span className="line-clamp-3">{waitingText(task, t)}</span>
        </p>
      ) : null}

      <footer className="flex h-6 items-center gap-2.5 text-xs text-fg-muted">
        <AssigneeAvatar agent={agent} size="sm" tooltip={false} ringClassName="ring-surface" />
        {progress.total > 0 ? (
          <span
            className={cn(
              'inline-flex items-center gap-1 tabular',
              progress.done === progress.total && 'text-success',
            )}
            aria-label={t('card.subtasks', progress)}
          >
            <ListChecks strokeWidth={1.75} className="size-3.5" aria-hidden />
            {progress.done}/{progress.total}
          </span>
        ) : null}
        {pull ? (
          <PullGlyph
            pull={pull}
            label={
              pull.checks === 'failing'
                ? `${t(`pull.stage.${pull.stage}`)} · ${t('pull.checks.failing')}`
                : t(`pull.stage.${pull.stage}`)
            }
          />
        ) : null}
        {hasPullLink ? (
          <GitPullRequest
            strokeWidth={1.75}
            className="size-3.5"
            role="img"
            aria-label={t('links.pull-request')}
          />
        ) : null}
        <span className="flex-1" />
        <DueDate task={task} />
      </footer>
    </article>
  );
}
