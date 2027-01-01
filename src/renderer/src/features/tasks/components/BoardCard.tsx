import {
  memo,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import type { Agent, Task } from '@/domain';
import { TaskCard } from './TaskCard';

export interface BoardCardProps {
  task: Task;
  stateId: string;
  agent: Agent | undefined;
  onOpen: (task: Task) => void;
  onPointerDown: (
    taskId: string,
    stateId: string,
  ) => (event: ReactPointerEvent<HTMLElement>) => void;
  onKeyDown: (task: Task, event: ReactKeyboardEvent<HTMLElement>) => void;
  keyboardHintId: string;
}

/** A card in its column. Memoised: a drag redraws the column's slots, not a thousand cards. */
export const BoardCard = memo(function BoardCard({
  task,
  stateId,
  agent,
  onOpen,
  onPointerDown,
  onKeyDown,
  keyboardHintId,
}: BoardCardProps) {
  return (
    <TaskCard
      task={task}
      agent={agent}
      onOpen={() => onOpen(task)}
      onPointerDown={onPointerDown(task.id, stateId)}
      onKeyDown={(event) => onKeyDown(task, event)}
      keyboardHintId={keyboardHintId}
    />
  );
});
