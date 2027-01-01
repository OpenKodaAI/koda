import { useTranslation } from 'react-i18next';
import type { Agent, Task, TaskWorkflow } from '@/domain';
import { capRows, type TaskKindCounts } from '../lib/summary';
import { MoreLink } from './MoreLink';
import { SectionHeading } from './SectionHeading';
import { TaskCounts } from './TaskCounts';
import { TaskRow } from './TaskRow';

export interface TasksSectionProps {
  counts: TaskKindCounts;
  /** Tasks that need you, are in review or in progress, in reading order. */
  active: Task[];
  agents: Agent[];
  workflow?: TaskWorkflow;
  max: number;
}

/** The work in motion: what waits on the user first, then what is in review and in progress. */
export function TasksSection({ counts, active, agents, workflow, max }: TasksSectionProps) {
  const { t } = useTranslation('home');
  const { shown, more } = capRows(active, max);
  const fresh = Object.values(counts).every((count) => count === 0);

  return (
    <section aria-labelledby="home-tasks" className="flex min-w-0 flex-col gap-1">
      <SectionHeading id="home-tasks" title={t('tasks.title')} to="/tasks">
        <TaskCounts counts={counts} workflow={workflow} />
      </SectionHeading>
      {shown.length === 0 ? (
        <p className="flex h-10 items-center text-base text-fg-muted">
          {t(fresh ? 'tasks.empty' : 'tasks.clear')}
        </p>
      ) : (
        <>
          <ul className="flex flex-col">
            {shown.map((task) => (
              <li key={task.id}>
                <TaskRow
                  task={task}
                  agent={agents.find((agent) => agent.id === task.assigneeAgentId)}
                  workflow={workflow}
                />
              </li>
            ))}
          </ul>
          {more > 0 ? <MoreLink to="/tasks">{t('more', { count: more })}</MoreLink> : null}
        </>
      )}
    </section>
  );
}
