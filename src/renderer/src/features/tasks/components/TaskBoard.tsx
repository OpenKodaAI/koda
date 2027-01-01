import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import type { Agent, Task } from '@/domain';
import { useReducedMotion } from '@/shared/preferences';
import { boardColumns } from '../lib/board';
import { columnTasks } from '../lib/filters';
import { isMoveKey, keyboardMove } from '../lib/keyboard-move';
import { closedStatuses, stateIdOf } from '../lib/meta';
import { useStateName } from '../lib/use-state-name';
import { moveTask } from '../store/task-commands';
import type { StateList } from '../store/use-board-tasks';
import { useStates } from '../store/use-team-workflow';
import { useTasksView } from '../store/view-store';
import { BoardColumn } from './BoardColumn';
import { BoardEdges } from './BoardEdges';
import { DragOverlay } from './DragOverlay';
import { useBoardDrag } from './use-board-drag';

export interface TaskBoardProps {
  tasks: Task[];
  /** The list of each state that is shown. */
  lists: Map<string, StateList>;
  /** Every task per state; absent while a filter is on, when only what is loaded can be counted. */
  totals?: Partial<Record<string, number>>;
  agents: Map<string, Agent>;
  showClosed: boolean;
  onOpen: (task: Task) => void;
  onAdd: (stateId: string) => void;
}

/** One column per workflow state, side by side; the board scrolls horizontally, each column vertically. */
export function TaskBoard({
  tasks,
  lists,
  totals,
  agents,
  showClosed,
  onOpen,
  onAdd,
}: TaskBoardProps) {
  const { t } = useTranslation('tasks');
  const states = useStates();
  const setShowClosed = useTasksView((state) => state.setShowClosed);
  const move = useCallback(
    (id: string, stateId: string, beforeId: string | null) => void moveTask(id, stateId, beforeId),
    [],
  );
  const nameOf = useStateName();
  const hintId = useId();
  const [announcement, setAnnouncement] = useState('');
  const refocus = useRef<string | null>(null);
  const reduced = useReducedMotion();
  const scroller = useRef<HTMLDivElement>(null);
  const { drag, x, y, registerColumn, startPointer, consumeClick } = useBoardDrag(
    scroller,
    move,
    reduced,
  );

  const collapsed = useTasksView((state) => state.collapsedColumns);
  const setCollapsed = useTasksView((state) => state.setColumnCollapsed);
  const columns = useMemo(
    () => boardColumns(states, tasks, showClosed, collapsed, totals),
    [states, tasks, showClosed, collapsed, totals],
  );
  const columnIds = useMemo(() => columns.map((column) => column.state.id), [columns]);

  const open = useCallback(
    (task: Task) => {
      if (!consumeClick()) onOpen(task);
    },
    [consumeClick, onOpen],
  );

  // Alt/⌥ + arrows move the focused card; focus follows it into its new column.
  const onCardKeyDown = useCallback(
    (task: Task, event: ReactKeyboardEvent<HTMLElement>) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (!isMoveKey(event.key) || drag) return;
      event.preventDefault();
      const next = keyboardMove(tasks, columnIds, task.id, event.key, states);
      if (!next) return;
      refocus.current = task.id;
      move(task.id, next.stateId, next.beforeId);
      const target = states.find((state) => state.id === next.stateId);
      const status = target ? nameOf(target) : next.stateId;
      setAnnouncement(
        next.stateId === stateIdOf(task, states)
          ? t('board.reordered', { key: task.key, position: next.position, total: next.total })
          : t('board.moved', { key: task.key, status, position: next.position, total: next.total }),
      );
    },
    [columnIds, drag, move, nameOf, states, t, tasks],
  );

  useEffect(() => {
    const id = refocus.current;
    if (!id) return;
    refocus.current = null;
    const title = scroller.current?.querySelector<HTMLElement>(
      `[data-task-id="${id}"] [data-card-title]`,
    );
    title?.focus({ preventScroll: true });
    title?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [tasks]);

  const dragged = drag ? tasks.find((task) => task.id === drag.taskId) : undefined;

  return (
    <div className="relative h-full min-h-0">
      <BoardEdges scroller={scroller} columns={columns.length} />
      <div
        ref={scroller}
        className="flex h-full min-h-0 gap-2 overflow-x-auto overflow-y-hidden px-4 pt-3 pb-2"
      >
        {columns.map(({ state, slim }) => (
          <BoardColumn
            key={state.id}
            state={state}
            slim={slim}
            onCollapsedChange={(next) => setCollapsed(state.id, next)}
            tasks={columnTasks(tasks, state.id, states)}
            list={lists.get(state.id)}
            total={totals?.[state.id]}
            onShowClosed={
              closedStatuses.has(state.category) && !lists.has(state.id)
                ? () => setShowClosed(true)
                : undefined
            }
            agents={agents}
            drag={drag}
            reduced={reduced}
            bodyRef={registerColumn(state.id)}
            onOpen={open}
            onAdd={onAdd}
            onCardPointerDown={startPointer}
            onCardKeyDown={onCardKeyDown}
            keyboardHintId={hintId}
          />
        ))}
        {drag && dragged ? (
          <DragOverlay
            drag={drag}
            task={dragged}
            agent={dragged.assigneeAgentId ? agents.get(dragged.assigneeAgentId) : undefined}
            x={x}
            y={y}
            reduced={reduced}
          />
        ) : null}
        <p id={hintId} className="sr-only">
          {t('board.keyboardHint')}
        </p>
        <p aria-live="polite" className="sr-only">
          {announcement}
        </p>
      </div>
    </div>
  );
}
