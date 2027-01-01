import { ChevronRight } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useTranslation } from 'react-i18next';
import type { Agent, Task } from '@/domain';
import { collapse, useVariants } from '@/design-system/motion';
import { cn } from '@/shared/lib/cn';
import { groupTasks, UNASSIGNED, type GroupBy } from '../lib/filters';
import { useTasksView } from '../store/view-store';
import { AssigneeAvatar } from './AssigneeAvatar';
import { asOption } from './assignee-option';
import { useStateName } from '../lib/use-state-name';
import type { StateList } from '../store/use-board-tasks';
import { useStates } from '../store/use-team-workflow';
import { ListEnd } from './ListEnd';
import { PriorityIcon } from './PriorityIcon';
import { StateGlyph } from './StateGlyph';
import { listGrid, TaskListRow } from './TaskListRow';

export interface TaskListProps {
  tasks: Task[];
  lists: Map<string, StateList>;
  agents: Map<string, Agent>;
  agentOrder: string[];
  selectedId?: string;
  onOpen: (task: Task) => void;
}

/** Grouped table with collapsible group headers. */
export function TaskList({ tasks, lists, agents, agentOrder, selectedId, onOpen }: TaskListProps) {
  const { t } = useTranslation('tasks');
  const groupBy = useTasksView((state) => state.groupBy);
  const collapsed = useTasksView((state) => state.collapsedGroups);
  const toggleGroup = useTasksView((state) => state.toggleGroup);
  const variants = useVariants(collapse);
  const states = useStates();
  const parts = [...lists.values()];
  // A group is complete when no list that feeds it has more.
  const partial = (id: string) =>
    groupBy === 'status' ? lists.get(id)?.hasMore : parts.some((part) => part.hasMore);
  const groups = groupTasks(tasks, groupBy, agentOrder, states);

  return (
    <div className="@container px-4 pt-2 pb-6 max-md:px-2" role="list" aria-label={t('view.list')}>
      <div
        className={cn(
          listGrid,
          'sticky top-0 z-10 h-8 bg-canvas px-3 text-2xs font-medium text-fg-muted max-md:hidden',
        )}
        aria-hidden
      >
        <span />
        <span>{t('columns.key')}</span>
        <span>{t('columns.title')}</span>
        <span className="hidden @4xl:block">{t('fields.labels')}</span>
        <span className="invisible @2xl:visible">{t('fields.assignee')}</span>
        <span className="invisible @2xl:visible">{t('fields.priority')}</span>
        <span className="text-right">{t('columns.updated')}</span>
      </div>
      {groups.map((group) => {
        const isCollapsed = collapsed.includes(group.id);
        return (
          <section key={group.id} role="listitem" className="mt-4">
            <button
              type="button"
              aria-expanded={!isCollapsed}
              onClick={() => toggleGroup(group.id)}
              className="flex h-8 w-full items-center gap-2 rounded-xl px-2 text-left text-sm text-fg-secondary transition-colors duration-(--duration-fast) hover:bg-hover hover:text-fg"
            >
              <ChevronRight
                strokeWidth={1.75}
                className={cn(
                  'size-3.5 text-fg-muted transition-transform duration-(--duration-base)',
                  !isCollapsed && 'rotate-90',
                )}
              />
              <GroupLabel groupBy={groupBy} id={group.id} agents={agents} />
              <span className="text-xs font-normal text-fg-muted tabular">
                {group.tasks.length}
                {partial(group.id) ? '+' : null}
              </span>
            </button>
            <AnimatePresence initial={false}>
              {isCollapsed ? null : (
                <motion.div
                  key="rows"
                  variants={variants}
                  initial="hidden"
                  animate="visible"
                  exit="exit"
                  className="overflow-hidden"
                >
                  {group.tasks.map((task) => (
                    <TaskListRow
                      key={task.id}
                      task={task}
                      agent={task.assigneeAgentId ? agents.get(task.assigneeAgentId) : undefined}
                      selected={task.id === selectedId}
                      onOpen={() => onOpen(task)}
                      statusBadge={groupBy !== 'status'}
                    />
                  ))}
                  {groupBy === 'status' && lists.has(group.id) ? (
                    <ListEnd lists={[lists.get(group.id)!]} />
                  ) : null}
                </motion.div>
              )}
            </AnimatePresence>
          </section>
        );
      })}
      {groupBy === 'status' ? null : <ListEnd lists={parts} />}
    </div>
  );
}

interface GroupLabelProps {
  groupBy: GroupBy;
  id: string;
  agents: Map<string, Agent>;
}

function GroupLabel({ groupBy, id, agents }: GroupLabelProps) {
  const { t } = useTranslation('tasks');
  const nameOf = useStateName();
  const states = useStates();
  if (groupBy === 'status') {
    const state = states.find((candidate) => candidate.id === id);
    if (!state) return <span>{id}</span>;
    return (
      <span className="flex items-center gap-2">
        <StateGlyph state={state} />
        <span>{nameOf(state)}</span>
      </span>
    );
  }
  if (groupBy === 'priority') {
    const priority = id as Task['priority'];
    return (
      <span className="flex items-center gap-2">
        <PriorityIcon priority={priority} />
        {t(`priority.${priority}`)}
      </span>
    );
  }
  const agent = id === UNASSIGNED ? undefined : agents.get(id);
  return (
    <span className="flex items-center gap-2">
      <AssigneeAvatar {...asOption} agent={agent} size="sm" />
      {agent?.name ?? t('unassigned')}
    </span>
  );
}
