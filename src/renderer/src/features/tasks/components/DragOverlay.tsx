import { motion, type MotionValue } from 'motion/react';
import { createPortal } from 'react-dom';
import type { Agent, Task } from '@/domain';
import { duration, ease } from '@/design-system/tokens';
import { TaskCard } from './TaskCard';
import type { DragState } from './use-board-drag';

export interface DragOverlayProps {
  drag: DragState;
  task: Task;
  agent: Agent | undefined;
  x: MotionValue<number>;
  y: MotionValue<number>;
  reduced: boolean;
}

const noop = () => {};

/** The lifted card that follows the pointer: shadow, slight tilt, settles flat on drop. */
export function DragOverlay({ drag, task, agent, x, y, reduced }: DragOverlayProps) {
  const transition = reduced ? { duration: 0 } : { duration: duration.base, ease: ease.out };
  return createPortal(
    <motion.div
      aria-hidden
      style={{ x, y, width: drag.width }}
      className="pointer-events-none fixed top-0 left-0 z-50"
    >
      <motion.div
        initial={{ rotate: 0, scale: 1 }}
        animate={drag.settling ? { rotate: 0, scale: 1 } : { rotate: 2, scale: 1.02 }}
        transition={transition}
      >
        <TaskCard task={task} agent={agent} onOpen={noop} lifted />
      </motion.div>
    </motion.div>,
    document.body,
  );
}
