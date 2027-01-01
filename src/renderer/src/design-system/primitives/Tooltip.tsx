import { Tooltip as RTooltip } from 'radix-ui';
import type { ReactElement, ReactNode } from 'react';
import { cn } from '@/shared/lib/cn';
import { floatingMotion } from './floating';
import { Kbd } from './Kbd';

export interface TooltipProviderProps {
  children: ReactNode;
  /** Hover delay before the first tooltip shows. */
  delayDuration?: number;
}

/** Mount once at the app root. 400ms first delay, then instant while moving between triggers. */
export function TooltipProvider({ children, delayDuration = 400 }: TooltipProviderProps) {
  return (
    <RTooltip.Provider delayDuration={delayDuration} skipDelayDuration={0}>
      {children}
    </RTooltip.Provider>
  );
}

export interface TooltipProps {
  /** Tooltip text. When empty, the child renders without a tooltip. */
  content: ReactNode;
  /** Optional shortcut shown after the text, e.g. `['mod', 'B']`. */
  kbd?: string[];
  side?: 'top' | 'right' | 'bottom' | 'left';
  align?: 'start' | 'center' | 'end';
  sideOffset?: number;
  /** Override the provider delay for this tooltip. */
  delayDuration?: number;
  /** Controlled open state (rarely needed). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
  /** The trigger: a single element that accepts a ref and event props. */
  children: ReactElement;
}

/** Short hint on hover or focus, with an optional keyboard shortcut. */
export function Tooltip({
  content,
  kbd,
  side = 'top',
  align = 'center',
  sideOffset = 6,
  delayDuration,
  open,
  onOpenChange,
  className,
  children,
}: TooltipProps) {
  if (content === null || content === undefined || content === '') return children;

  return (
    <RTooltip.Root delayDuration={delayDuration} open={open} onOpenChange={onOpenChange}>
      <RTooltip.Trigger asChild>{children}</RTooltip.Trigger>
      <RTooltip.Portal>
        <RTooltip.Content
          side={side}
          align={align}
          sideOffset={sideOffset}
          collisionPadding={8}
          className={cn(
            'z-70 flex max-w-72 items-center gap-2 rounded-md bg-overlay px-2.5 py-1.5 text-xs text-fg shadow-md select-none',
            'origin-(--radix-tooltip-content-transform-origin)',
            floatingMotion,
            className,
          )}
        >
          <span>{content}</span>
          {kbd ? <Kbd keys={kbd} bare className="text-fg-muted" /> : null}
        </RTooltip.Content>
      </RTooltip.Portal>
    </RTooltip.Root>
  );
}
