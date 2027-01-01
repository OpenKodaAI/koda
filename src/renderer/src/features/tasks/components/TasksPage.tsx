import { Columns3, List, ListChecks, Plus } from 'lucide-react';
import { useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router';
import type { Task } from '@/domain';
import {
  Button,
  ComingSoon,
  Page,
  PageHeader,
  SearchInput,
  SegmentedControl,
} from '@/design-system/primitives';
import { coreTaskId, useAgentViews, useLeadAgent, useTaskCounts } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';
import { RightPanelContent, usePageBar, usePageTab } from '@/shared/layout';
import { activeFilterCount } from '../lib/filters';
import { useBoardTasks } from '../store/use-board-tasks';
import { useOpenTask } from '../store/use-open-task';
import { useStates } from '../store/use-team-workflow';
import { useTasksView, type TasksView } from '../store/view-store';
import { ActiveFilters } from './ActiveFilters';
import { LoadError } from './LoadError';
import { TaskBoard } from './TaskBoard';
import { TaskDrawer } from './TaskDrawer';
import { TaskList } from './TaskList';
import { NewTaskDialog } from './NewTaskDialog';
import { TasksEmpty } from './TasksEmpty';
import { TasksSidePanel } from './TasksSidePanel';
import { TasksSkeleton } from './TasksSkeleton';
import { TasksToolbar } from './TasksToolbar';
import { useNewParam } from './use-new-param';

/** `/tasks` and `/tasks/:taskId`: board or list, with the task drawer over it. */
export function TasksPage() {
  const { t } = useTranslation('tasks');
  const navigate = useNavigate();
  const { taskId } = useParams<{ taskId: string }>();

  const agentRows = useAgentViews();
  const agents = useMemo(
    () => (agentRows.data ?? []).filter((agent) => agent.state !== 'archived'),
    [agentRows.data],
  );
  const counts = useTaskCounts().data;
  const lead = useLeadAgent();
  const view = useTasksView();
  const states = useStates();
  // One column of a board fills a phone, and the others are out of sight. There it is a list.
  const phone = usePageBar() !== null;
  const openNew = useCallback((open: boolean) => useTasksView.getState().setNewTaskOpen(open), []);
  useNewParam(view.newTaskOpen, openNew);
  // History and old assignments can name an agent that is archived now.
  const agentMap = useMemo(
    () => new Map((agentRows.data ?? []).map((agent) => [agent.id, agent])),
    [agentRows.data],
  );
  const { filters, query, showClosed } = view;
  const boardQuery = useMemo(() => ({ filters, query, showClosed }), [filters, query, showClosed]);
  const board = useBoardTasks(states, boardQuery);
  const { tasks } = board;
  const opened = useOpenTask(taskId, states);
  const selected = taskId ? opened.task : undefined;
  const missing = taskId !== undefined && opened.status === 'error' && opened.data === undefined;

  usePageTab({
    title: selected ? `${selected.key} · ${t('title')}` : t('title'),
    icon: <ListChecks strokeWidth={1.75} />,
  });

  const openTask = useCallback((task: Task) => navigate(`/tasks/${task.id}`), [navigate]);
  const addIn = useCallback(
    (stateId: string) => view.setNewTaskOpen(true, stateId),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- store actions are stable
    [],
  );
  const filtered = activeFilterCount(view.filters) > 0 || view.query.trim() !== '';
  const total =
    counts && Object.values(counts.byState).reduce<number>((sum, n) => sum + (n ?? 0), 0);
  const labels = useMemo(() => Object.keys(counts?.byLabel ?? {}), [counts]);

  if (board.status === 'unavailable') {
    // This Core does not serve tasks (L30 §5.3).
    return (
      <Page>
        <PageHeader title={t('title')} />
        <ComingSoon fill />
      </Page>
    );
  }

  let body;
  if (board.status === 'loading') body = <TasksSkeleton />;
  else if (board.status === 'error')
    body = <LoadError error={board.error} onRetry={board.refetch} />;
  else if (total === 0 && !filtered && tasks.length === 0)
    body = (
      <TasksEmpty
        kind="none"
        lead={lead}
        onCreate={() => view.setNewTaskOpen(true)}
        onClearFilters={view.clearFilters}
      />
    );
  else if (tasks.length === 0 && filtered)
    body = (
      <TasksEmpty
        kind="filtered"
        lead={lead}
        onCreate={() => view.setNewTaskOpen(true)}
        onClearFilters={view.clearFilters}
      />
    );
  else if (view.view === 'board' && !phone)
    body = (
      <TaskBoard
        tasks={tasks}
        lists={board.lists}
        totals={filtered ? undefined : counts?.byState}
        agents={agentMap}
        showClosed={view.showClosed}
        onOpen={openTask}
        onAdd={addIn}
      />
    );
  else
    body = (
      <div className="h-full overflow-y-auto">
        <TaskList
          tasks={tasks}
          lists={board.lists}
          agents={agentMap}
          agentOrder={agents.map((agent) => agent.id)}
          selectedId={taskId && coreTaskId(taskId)}
          onOpen={openTask}
        />
      </div>
    );

  return (
    <Page>
      <PageHeader
        title={t('title')}
        count={counts?.open}
        search={
          <SearchInput
            value={view.query}
            onValueChange={view.setQuery}
            placeholder={t('toolbar.search')}
            aria-label={t('toolbar.search')}
            size="sm"
            containerClassName="w-44"
          />
        }
        actions={
          <>
            <TasksToolbar labels={labels} agents={agents} />
            {phone ? null : (
              <SegmentedControl<TasksView>
                size="sm"
                aria-label={t('view.label')}
                value={view.view}
                onValueChange={view.setView}
                options={[
                  {
                    value: 'board',
                    label: <span className="sr-only">{t('view.board')}</span>,
                    icon: <Columns3 strokeWidth={1.75} />,
                  },
                  {
                    value: 'list',
                    label: <span className="sr-only">{t('view.list')}</span>,
                    icon: <List strokeWidth={1.75} />,
                  },
                ]}
              />
            )}
            <Button
              variant="primary"
              size="sm"
              compact
              icon={<Plus strokeWidth={1.75} />}
              onClick={() => view.setNewTaskOpen(true)}
              className="ml-1.5"
            >
              {t('newTask.button')}
            </Button>
          </>
        }
      />
      <ActiveFilters labels={labels} agents={agents} />
      {missing ? (
        <p role="alert" className="flex items-center gap-2 px-6 pb-2 text-sm text-warning">
          <span className="flex-1">
            {opened.error ? translateMessage(opened.error.messageRef) : t('loadFailed')}
          </span>
          <Button size="xs" variant="ghost" onClick={() => void opened.refetch()}>
            {t('common:actions.retry')}
          </Button>
          <Button size="xs" variant="ghost" onClick={() => navigate('/tasks')}>
            {t('common:actions.close')}
          </Button>
        </p>
      ) : null}
      <div className="min-h-0 flex-1">{body}</div>

      <TaskDrawer
        task={selected}
        agents={agents}
        agentMap={agentMap}
        onClose={() => navigate('/tasks')}
      />
      <NewTaskDialog agents={agents} />
      <RightPanelContent kind="overview">
        <TasksSidePanel agents={agents} />
      </RightPanelContent>
    </Page>
  );
}
