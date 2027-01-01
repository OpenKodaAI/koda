import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, ComingSoon, EmptyState, Skeleton } from '@/design-system/primitives';
import type { AgentTasks } from '../store/use-agent-tasks';

/** The agent's tasks once the Core answered: loading, failed with another try, or `children`. */
export function AgentTasksState({ tasks, children }: { tasks: AgentTasks; children: ReactNode }) {
  const { t } = useTranslation('agents');
  if (tasks.status === 'unavailable') return <ComingSoon />;
  if (tasks.status === 'loading')
    return (
      <div role="status" aria-label={t('home.loadingTasks')} className="px-2">
        <Skeleton lines={3} />
      </div>
    );
  if (tasks.status === 'error')
    return (
      <EmptyState
        size="sm"
        title={t('home.tasksFailed')}
        action={
          <Button size="sm" variant="secondary" onClick={tasks.refetch}>
            {t('common:actions.retry')}
          </Button>
        }
      />
    );
  return children;
}
