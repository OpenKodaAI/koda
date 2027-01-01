import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { IconButton } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { useReducedMotion } from '@/shared/preferences';

export interface BoardEdgesProps {
  scroller: RefObject<HTMLElement | null>;
  /** How many columns there are: with more or fewer, the edges are measured again. */
  columns: number;
}

/** Less than this out of sight is the padding of the board and no column. */
const SLACK = 24;

/** Where the board goes on out of sight: a fade over the cut column and an arrow to move along. */
export function BoardEdges({ scroller, columns }: BoardEdgesProps) {
  const { t } = useTranslation('tasks');
  const reduced = useReducedMotion();
  const [more, setMore] = useState({ left: false, right: false });

  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const measure = () => {
      const left = element.scrollLeft > SLACK;
      const right = element.scrollWidth - element.clientWidth - element.scrollLeft > SLACK;
      setMore((now) => (now.left === left && now.right === right ? now : { left, right }));
    };
    measure();
    element.addEventListener('scroll', measure, { passive: true });
    const size = new ResizeObserver(measure);
    size.observe(element);
    return () => {
      element.removeEventListener('scroll', measure);
      size.disconnect();
    };
  }, [scroller, columns]);

  const go = (direction: -1 | 1) => {
    const element = scroller.current;
    element?.scrollBy({
      left: direction * element.clientWidth * 0.8,
      behavior: reduced ? 'auto' : 'smooth',
    });
  };

  return (
    <>
      {(['left', 'right'] as const).map((side) =>
        more[side] ? (
          <div
            key={side}
            className={cn(
              'pointer-events-none absolute inset-y-0 z-10 flex w-16 items-center',
              side === 'left'
                ? 'left-0 justify-start bg-linear-to-r from-canvas to-transparent pl-1.5'
                : 'right-0 justify-end bg-linear-to-l from-canvas to-transparent pr-1.5',
            )}
          >
            <IconButton
              size="sm"
              variant="secondary"
              label={t(side === 'left' ? 'board.previous' : 'board.next')}
              onClick={() => go(side === 'left' ? -1 : 1)}
              className="pointer-events-auto rounded-full shadow-md"
            >
              {side === 'left' ? (
                <ChevronLeft strokeWidth={1.75} />
              ) : (
                <ChevronRight strokeWidth={1.75} />
              )}
            </IconButton>
          </div>
        ) : null,
      )}
    </>
  );
}
