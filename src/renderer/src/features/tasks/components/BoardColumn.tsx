import { FoldHorizontal, Plus } from 'lucide-react';
import { motion } from 'motion/react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { Agent, Task, WorkflowState } from '@/domain';
import { Button, IconButton } from '@/design-system/primitives';
import { duration, ease } from '@/design-system/tokens';
import { useFirstRows } from '@/shared/hooks/use-first-rows';
import { cn } from '@/shared/lib/cn';
import { useStateName } from '../lib/use-state-name';
import type { StateList } from '../store/use-board-tasks';
import { BoardCard, type BoardCardProps } from './BoardCard';
import { ListEnd } from './ListEnd';
import { StateGlyph } from './StateGlyph';

import type { DragState } from './use-board-drag';

export interface BoardColumnProps {
  state: WorkflowState;
  /** Collapsed: a slim strip with the name and count that still takes drops. */
  slim?: boolean;
  onCollapsedChange: (collapsed: boolean) => void;
  tasks: Task[];
  /** Absent for closed work that is not shown. */
  list?: StateList;
  /** Every task in the state, when it is known. */
  total?: number;
  /** Set when the column hides closed work. */
  onShowClosed?: () => void;
  agents: Map<string, Agent>;
  drag: DragState | null;
  reduced: boolean;
  bodyRef: (element: HTMLElement | null) => void;
  onOpen: (task: Task) => void;
  onAdd: (stateId: string) => void;
  onCardPointerDown: BoardCardProps['onPointerDown'];
  onCardKeyDown: BoardCardProps['onKeyDown'];
  /** Describes the keyboard moves on each card. */
  keyboardHintId: string;
}

/** More than the highest window shows of a column. */
const FIRST_CARDS = 12;

/** Above this many cards a move no longer animates the others: measuring them all is slow. */
const ANIMATED_CARDS = 60;

/** One state column: header with glyph, name, count and `+`; a body that scrolls on its own. */
export function BoardColumn({
  state,
  slim,
  onCollapsedChange,
  tasks,
  list,
  total,
  onShowClosed,
  agents,
  drag,
  reduced,
  bodyRef,
  onOpen,
  onAdd,
  onCardPointerDown,
  onCardKeyDown,
  keyboardHintId,
}: BoardColumnProps) {
  const { t } = useTranslation('tasks');
  const name = useStateName()(state);
  const drawn = useFirstRows(tasks.length, FIRST_CARDS);
  const visible = drag ? tasks.filter((task) => task.id !== drag.taskId) : tasks;
  const over = drag?.overStatus === state.id;
  const placeholderBefore = over ? drag.beforeId : undefined;
  const loaded = visible.length + (over ? 1 : 0);
  // What is loaded is the count unless more is waiting; then it is the total, or a minimum.
  const partial = !list || list.hasMore;
  const count = !partial ? `${loaded}` : (total ?? (list ? `${loaded}+` : null));
  // Cards that only join do not move the others, so nothing has to be measured until all are there.
  const animated = visible.length <= ANIMATED_CARDS && drawn >= tasks.length;
  const layout = reduced ? { duration: 0 } : { duration: duration.slow, ease: ease.out };

  const placeholder = drag ? (
    <motion.div
      key="placeholder"
      data-drop-placeholder
      layout="position"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={layout}
      style={{ height: drag.height }}
      className="shrink-0 rounded-lg border border-dashed border-line-strong bg-hover"
    />
  ) : null;

  const items: ReactNode[] = [];
  for (const task of visible.slice(0, drawn)) {
    if (placeholderBefore === task.id) items.push(placeholder);
    items.push(
      <motion.div
        key={task.id}
        layout={animated ? 'position' : false}
        transition={layout}
        // A card out of view is not painted and its glyphs stand still. The margin keeps the outline
        // of a focused card.
        className="[contain-intrinsic-size:auto_120px] [content-visibility:auto] [overflow-clip-margin:4px]"
      >
        <BoardCard
          task={task}
          stateId={state.id}
          agent={task.assigneeAgentId ? agents.get(task.assigneeAgentId) : undefined}
          onOpen={onOpen}
          onPointerDown={onCardPointerDown}
          onKeyDown={onCardKeyDown}
          keyboardHintId={keyboardHintId}
        />
      </motion.div>,
    );
  }
  if (over && placeholderBefore === null) items.push(placeholder);

  if (slim && !(over && drag)) {
    return (
      <section
        ref={bodyRef}
        aria-label={name}
        data-slim
        className={cn(
          'flex h-full w-10 shrink-0 flex-col items-center gap-1 rounded-xl py-1.5 transition-colors duration-(--duration-fast)',
          over ? 'bg-hover ring-1 ring-line-strong' : 'hover:bg-hover',
        )}
      >
        <button
          type="button"
          aria-expanded={false}
          onClick={() => onCollapsedChange(false)}
          className="flex w-8 flex-col items-center gap-2.5 rounded-lg py-1.5 outline-none focus-visible:outline-2 focus-visible:outline-ring"
        >
          <StateGlyph state={state} />
          <span className="text-sm font-medium whitespace-nowrap text-fg-secondary [writing-mode:vertical-rl]">
            {name}
          </span>
          <span className="text-xs text-fg-muted tabular">{count}</span>
          <span className="sr-only">{t('column.expand')}</span>
        </button>
      </section>
    );
  }

  return (
    <section
      aria-label={name}
      className={cn(
        'flex h-full w-[280px] shrink-0 flex-col rounded-xl transition-colors duration-(--duration-fast)',
        over ? 'bg-hover ring-1 ring-line-strong' : 'bg-transparent',
      )}
    >
      <header className="group flex h-9 shrink-0 items-center gap-2 px-2.5">
        <StateGlyph state={state} />
        <h2 className="truncate text-sm font-medium text-fg">{name}</h2>
        <span className="text-xs text-fg-muted tabular">{count}</span>
        <span className="flex-1" />
        <IconButton
          label={t('column.collapse', { status: name })}
          size="sm"
          className="opacity-0 group-focus-within:opacity-100 group-hover:opacity-100"
          onClick={() => onCollapsedChange(true)}
        >
          <FoldHorizontal strokeWidth={1.75} />
        </IconButton>
        <IconButton
          label={t('column.add', { status: name })}
          size="sm"
          className="opacity-0 group-focus-within:opacity-100 group-hover:opacity-100"
          onClick={() => onAdd(state.id)}
        >
          <Plus strokeWidth={1.75} />
        </IconButton>
      </header>

      <div
        ref={bodyRef}
        className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-1.5 pt-1 pb-3"
      >
        {items}
        {onShowClosed && !over ? (
          <div className="flex flex-col items-center gap-1 rounded-lg border border-dashed border-line p-3 text-center text-xs text-fg-muted">
            {total === undefined
              ? t('column.closedHidden')
              : t('column.closedCount', { count: total })}
            <Button size="xs" variant="ghost" onClick={onShowClosed}>
              {t('toolbar.showClosed')}
            </Button>
          </div>
        ) : visible.length === 0 && !over ? (
          <div className="flex h-20 items-center justify-center rounded-lg border border-dashed border-line text-xs text-fg-muted">
            {t('column.empty')}
          </div>
        ) : null}
        {list && drawn >= tasks.length ? <ListEnd lists={[list]} /> : null}
      </div>
    </section>
  );
}
