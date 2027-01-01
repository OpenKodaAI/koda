import { Link } from 'react-router';
import { AgentAvatar } from '@/design-system/mascots';
import { StatusGlyph } from '@/design-system/primitives';
import { useAgentViews, useTask } from '@/services';
import { BlockCard } from '../BlockCard';
import { useBlocksT } from '../use-blocks-t';
import { EntitySkeleton, EntityUnavailable } from './EntityState';
import { PriorityGlyph } from './PriorityGlyph';
import { taskGlyph } from './task-meta';

export interface TaskCardProps {
  taskId: string;
}

/** Task reference: status glyph, key, title, priority and assignee. Opens the task. */
export function TaskCard({ taskId }: TaskCardProps) {
  const { t } = useBlocksT();
  const { data: task, status } = useTask(taskId);
  const agents = useAgentViews();

  if (!task && status === 'loading') return <EntitySkeleton label={t('entity.loading')} />;
  if (!task) return <EntityUnavailable text={t('entity.taskUnavailable', { id: taskId })} />;
  const agent = agents.data?.find((item) => item.id === task.assigneeAgentId);

  return (
    <BlockCard
      narrow
      className="group flex items-start gap-2.5 p-3.5 transition-colors duration-(--duration-fast) hover:border-line-strong hover:bg-raised"
    >
      <StatusGlyph
        status={taskGlyph[task.status]}
        className="mt-0.5"
        label={t(`task.status.${task.status}`)}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <Link
          to={`/tasks/${task.id}`}
          className="flex min-w-0 items-baseline gap-2 outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-line-strong"
        >
          <span className="truncate text-sm font-medium text-fg">{task.title}</span>
          <span className="shrink-0 font-mono text-xs text-fg-muted">{task.key}</span>
        </Link>
        <div className="flex items-center gap-3 text-xs text-fg-muted">
          <span>{t(`task.status.${task.status}`)}</span>
          <span className="flex items-center gap-1.5">
            <PriorityGlyph priority={task.priority} />
            {t(`task.priority.${task.priority}`)}
          </span>
          {agent ? (
            <span className="flex min-w-0 items-center gap-1.5">
              <AgentAvatar
                agent={agent}
                size="xs"
                showStatus={false}
                animated={false}
                label={null}
              />
              <span className="truncate">{agent.name}</span>
            </span>
          ) : null}
        </div>
      </div>
    </BlockCard>
  );
}
