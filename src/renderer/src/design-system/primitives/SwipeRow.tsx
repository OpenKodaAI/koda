import { motion, useMotionValue, useTransform, type PanInfo } from 'motion/react';
import { useRef, type MouseEvent, type ReactNode } from 'react';
import { spring } from '@/design-system/tokens';
import { useTouch } from '@/shared/hooks/use-touch';
import { cn } from '@/shared/lib/cn';

/** How far a row is pulled until letting it go does something. */
const FAR = 84;
/** Less is a tap with an unsteady finger. */
const MOVED = 6;

export interface SwipeAction {
  icon: ReactNode;
  onAct: () => void;
}

export interface SwipeRowProps {
  /** What a pull to the right does, and to the left. */
  right?: SwipeAction | undefined;
  left?: SwipeAction | undefined;
  children: ReactNode;
}

/**
 * A row that a finger pulls aside for its most common actions, where a mouse would have buttons on
 * hover. With another pointer it is the row and nothing else. The same actions must be somewhere
 * else too: a pull cannot be seen and a screen reader has none.
 */
export function SwipeRow({ right, left, children }: SwipeRowProps) {
  const touch = useTouch();
  const x = useMotionValue(0);
  const moved = useRef(false);
  const showRight = useTransform(x, [0, 24, FAR], [0, 0.4, 1]);
  const showLeft = useTransform(x, [-FAR, -24, 0], [1, 0.4, 0]);
  if (!touch || (!right && !left)) return children;

  const end = (_event: unknown, { offset }: PanInfo) => {
    if (offset.x > FAR) right?.onAct();
    else if (offset.x < -FAR) left?.onAct();
  };
  // Letting go is not a press on the row.
  const stop = (event: MouseEvent) => {
    if (!moved.current) return;
    event.preventDefault();
    event.stopPropagation();
  };
  const side =
    'pointer-events-none absolute inset-y-0 flex items-center text-fg-secondary [&_svg]:size-5';
  return (
    <div className="relative overflow-x-clip">
      {right ? (
        <motion.span aria-hidden style={{ opacity: showRight }} className={cn(side, 'left-4')}>
          {right.icon}
        </motion.span>
      ) : null}
      {left ? (
        <motion.span aria-hidden style={{ opacity: showLeft }} className={cn(side, 'right-4')}>
          {left.icon}
        </motion.span>
      ) : null}
      <motion.div
        drag="x"
        dragDirectionLock
        dragSnapToOrigin
        dragConstraints={{ left: 0, right: 0 }}
        dragElastic={{ left: left ? 0.8 : 0, right: right ? 0.8 : 0 }}
        dragTransition={{ bounceStiffness: 500, bounceDamping: 40 }}
        transition={spring.control}
        style={{ x }}
        onPointerDown={() => (moved.current = false)}
        onDrag={(_event, { offset }) => {
          if (Math.abs(offset.x) > MOVED) moved.current = true;
        }}
        onDragEnd={end}
        onClickCapture={stop}
      >
        {children}
      </motion.div>
    </div>
  );
}
