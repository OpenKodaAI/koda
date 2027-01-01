import type { MouseEvent, ReactNode, Ref } from 'react';
import { Tooltip } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';

export interface RailButtonProps {
  label: string;
  kbd?: string[];
  active?: boolean;
  /** Small dot on the top-right corner. */
  dot?: 'default' | 'warning' | false;
  onClick?: (event: MouseEvent<HTMLButtonElement>) => void;
  children: ReactNode;
  ref?: Ref<HTMLButtonElement>;
}

/** 36px icon button in the collapsed rail, with its tooltip on the right. */
export function RailButton({
  label,
  kbd,
  active,
  dot,
  onClick,
  children,
  ref,
  ...props
}: RailButtonProps) {
  return (
    <Tooltip content={label} kbd={kbd} side="right" sideOffset={10}>
      <button
        ref={ref}
        type="button"
        aria-label={label}
        aria-current={active ? 'page' : undefined}
        onClick={onClick}
        onAuxClick={(event) => event.button === 1 && onClick?.(event)}
        className={cn(
          'relative flex size-9 shrink-0 items-center justify-center rounded-full text-fg-muted outline-none',
          'transition-[background-color,color,transform] duration-(--duration-fast) ease-out active:scale-[0.94]',
          'hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-ring',
          '[&_svg:not([class*=size-])]:size-5',
          active && 'bg-selected text-fg hover:bg-selected',
        )}
        {...props}
      >
        {children}
        {dot ? (
          <span
            aria-hidden
            className={cn(
              'absolute top-1.5 right-1.5 size-2 rounded-full ring-2 ring-frame',
              dot === 'warning' ? 'bg-warning-mark' : 'bg-ai',
            )}
          />
        ) : null}
      </button>
    </Tooltip>
  );
}
