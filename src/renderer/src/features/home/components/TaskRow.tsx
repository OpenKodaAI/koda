import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { Agent, Task, TaskWorkflow } from '@/domain';
import { AgentAvatar } from '@/design-system/mascots';
import { cn } from '@/shared/lib/cn';
import { StateGlyph } from '@/features/tasks';
import { taskState } from '../lib/summary';
import { rowLink } from '../lib/styles';

export interface TaskRowProps {
  task: Task;
  agent?: Agent;
  workflow?: TaskWorkflow;
}

/** `◐ Pay button ignores first tap on Safari   KODA-41 (Rune)`. The mark is the state. */
export function TaskRow({ task, agent, workflow }: TaskRowProps) {
  const { t } = useTranslation('home');
  const state = taskState(task, workflow);
  const name = state.name ?? t(`tasks.status.${task.status}`);

  return (
    <Link to={`/tasks/${task.id}`} title={name} className={rowLink}>
      <StateGlyph state={state} size={16} label={name} />
      <span
        className={cn(
          'min-w-0 flex-1 truncate text-fg',
          task.status === 'needs-you' && 'font-medium',
        )}
      >
        {task.title}
      </span>
      <span className="shrink-0 font-mono text-[11px] text-fg-muted">{task.key}</span>
      {agent ? (
        <AgentAvatar
          agent={agent}
          size="xs"
          showStatus={false}
          animated={false}
          label={t('tasks.assignee', { name: agent.name })}
        />
      ) : (
        <span aria-hidden className="size-[18px] shrink-0" />
      )}
    </Link>
  );
}
