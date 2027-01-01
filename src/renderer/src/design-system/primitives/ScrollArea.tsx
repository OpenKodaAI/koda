import { ScrollArea as RScrollArea } from 'radix-ui';
import { useMemo, type ReactNode, type Ref, type UIEventHandler } from 'react';
import { useScrollFocusable } from '@/shared/hooks/use-scroll-focusable';
import { mergeRefs } from '@/shared/lib/merge-refs';
import { cn } from '@/shared/lib/cn';

export interface ScrollAreaProps {
  children: ReactNode;
  /** Classes for the outer box; give it a height (or flex-1 + min-h-0). */
  className?: string;
  /** Classes for the scrolling viewport. */
  viewportClassName?: string;
  /** Ref to the scrolling element, e.g. for virtualization or scroll-to-bottom. */
  viewportRef?: Ref<HTMLDivElement>;
  orientation?: 'vertical' | 'horizontal' | 'both';
  onScroll?: UIEventHandler<HTMLDivElement>;
  ref?: Ref<HTMLDivElement>;
}

function Scrollbar({ orientation }: { orientation: 'vertical' | 'horizontal' }) {
  return (
    <RScrollArea.Scrollbar
      orientation={orientation}
      className={cn(
        'z-10 flex touch-none p-0.5 select-none',
        'transition-opacity duration-(--duration-base) data-[state=hidden]:opacity-0',
        orientation === 'vertical' ? 'h-full w-2.5' : 'h-2.5 flex-col',
      )}
    >
      <RScrollArea.Thumb
        className={cn(
          'relative flex-1 rounded-full bg-line-strong transition-colors hover:bg-fg-faint',
          'before:absolute before:top-1/2 before:left-1/2 before:size-full before:min-h-8 before:min-w-8 before:-translate-1/2',
        )}
      />
    </RScrollArea.Scrollbar>
  );
}

/** Scroll container with a thin overlay scrollbar that appears while scrolling or hovering. */
export function ScrollArea({
  children,
  className,
  viewportClassName,
  viewportRef,
  orientation = 'vertical',
  onScroll,
  ref,
}: ScrollAreaProps) {
  // Keyboard users need a tab stop to scroll a region with nothing focusable inside.
  const [focusRef, tabIndex] = useScrollFocusable<HTMLDivElement>();
  const mergedRef = useMemo(() => mergeRefs(focusRef, viewportRef), [focusRef, viewportRef]);
  return (
    <RScrollArea.Root
      ref={ref}
      type="hover"
      scrollHideDelay={600}
      className={cn('relative overflow-hidden', className)}
    >
      <RScrollArea.Viewport
        ref={mergedRef}
        tabIndex={tabIndex}
        onScroll={onScroll}
        className={cn(
          'size-full rounded-[inherit] focus-visible:-outline-offset-2',
          // Radix wraps content in `display: table`, which defeats truncation; vertical-only lists don't need it.
          orientation === 'vertical' && '[&>div]:block!',
          viewportClassName,
        )}
      >
        {children}
      </RScrollArea.Viewport>
      {orientation !== 'horizontal' ? <Scrollbar orientation="vertical" /> : null}
      {orientation !== 'vertical' ? <Scrollbar orientation="horizontal" /> : null}
      <RScrollArea.Corner />
    </RScrollArea.Root>
  );
}
