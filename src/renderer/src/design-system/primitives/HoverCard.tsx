import { HoverCard as RHoverCard } from 'radix-ui';
import type { ReactElement, ReactNode } from 'react';
import { cn } from '@/shared/lib/cn';
import { floatingMotion, floatingSurface } from './floating';

export interface HoverCardProps {
  /** Card body shown on hover. */
  content: ReactNode;
  /** The trigger: a single element (usually a link or a name). */
  children: ReactElement;
  side?: 'top' | 'right' | 'bottom' | 'left';
  align?: 'start' | 'center' | 'end';
  sideOffset?: number;
  openDelay?: number;
  closeDelay?: number;
  className?: string;
}

/** Rich preview of a person, agent or item when hovering its name. Pointer-only; keep it optional. */
export function HoverCard({
  content,
  children,
  side = 'bottom',
  align = 'start',
  sideOffset = 6,
  openDelay = 500,
  closeDelay = 120,
  className,
}: HoverCardProps) {
  return (
    <RHoverCard.Root openDelay={openDelay} closeDelay={closeDelay}>
      <RHoverCard.Trigger asChild>{children}</RHoverCard.Trigger>
      <RHoverCard.Portal>
        <RHoverCard.Content
          side={side}
          align={align}
          sideOffset={sideOffset}
          collisionPadding={8}
          className={cn(
            floatingSurface,
            floatingMotion,
            'w-72 origin-(--radix-hover-card-content-transform-origin) p-3 text-sm',
            className,
          )}
        >
          {content}
        </RHoverCard.Content>
      </RHoverCard.Portal>
    </RHoverCard.Root>
  );
}
