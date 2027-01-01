import { ListChecks } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { Agent } from '@/domain';
import { Button, EmptyState, SegmentedControl } from '@/design-system/primitives';
import { ListEnd } from '@/features/tasks';
import type { AgentTasks } from '../store/use-agent-tasks';
import { AgentTasksState } from './AgentTasksState';
import { HomeTaskRow } from './HomeTaskRow';

export interface HomeTasksTabProps {
  agent: Agent;
  tasks: AgentTasks;
}

type TaskFilter = 'open' | 'needs-you' | 'closed' | 'all';

function matching({ open, closed }: AgentTasks, filter: TaskFilter) {
  if (filter === 'closed') return closed;
  if (filter === 'needs-you') return open.filter((task) => task.status === 'needs-you');
  return filter === 'open' ? open : [...open, ...closed];
}

/** The tasks assigned to the agent: open ones first, closed ones a page at a time. */
export function HomeTasksTab({ agent, tasks }: HomeTasksTabProps) {
  const { t } = useTranslation('agents');
  const [filter, setFilter] = useState<TaskFilter>('open');
  const visible = matching(tasks, filter);
  const { closedList } = tasks;

  return (
    <div className="flex flex-col gap-3">
      <SegmentedControl
        size="sm"
        fullWidth
        value={filter}
        onValueChange={setFilter}
        options={(['open', 'needs-you', 'closed', 'all'] as const).map((value) => ({
          value,
          label: t(`home.taskFilter.${value}`),
        }))}
      />
      <AgentTasksState tasks={tasks}>
        {visible.length === 0 ? (
          <EmptyState
            size="sm"
            icon={<ListChecks strokeWidth={1.75} className="size-5" />}
            title={t('home.noTasksFilter')}
            description={t('home.noTasksHint', { name: agent.name })}
            action={
              <Button asChild size="sm" variant="secondary">
                <Link to="/tasks">{t('home.openTasks')}</Link>
              </Button>
            }
          />
        ) : (
          <div className="flex flex-col gap-0.5">
            {visible.map((task) => (
              <HomeTaskRow key={task.id} task={task} />
            ))}
            {closedList && (filter === 'closed' || filter === 'all') ? (
              <ListEnd lists={[closedList]} />
            ) : null}
          </div>
        )}
      </AgentTasksState>
    </div>
  );
}
