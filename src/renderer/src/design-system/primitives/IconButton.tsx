import { cva } from 'class-variance-authority';
import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react';
import { cn } from '@/shared/lib/cn';

const iconButtonVariants = cva(
  [
    'touch-target relative inline-flex shrink-0 items-center justify-center rounded-full select-none',
    'transition-[background-color,color,transform,opacity] duration-(--duration-press) ease-press',
    'active:scale-90 disabled:pointer-events-none disabled:opacity-35',
    '[&_svg]:shrink-0',
  ],
  {
    variants: {
      variant: {
        ghost: 'text-fg-muted hover:bg-hover hover:text-fg',
        secondary: 'bg-control text-fg hover:bg-control-hover active:bg-control-press',
        outline: 'bg-control text-fg hover:bg-control-hover active:bg-control-press',
        primary: 'bg-accent text-accent-fg hover:bg-accent-hover',
      },
      // Matches Button heights so icon and text buttons line up in a toolbar.
      size: {
        xs: "size-control-xs [&_svg:not([class*='size-'])]:size-3.5",
        sm: "size-control-sm [&_svg:not([class*='size-'])]:size-4",
        md: "size-control-md [&_svg:not([class*='size-'])]:size-4",
        lg: "size-control-lg [&_svg:not([class*='size-'])]:size-4.5",
      },
    },
    defaultVariants: { variant: 'ghost', size: 'md' },
  },
);

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** Required accessible name. Wrap in <Tooltip> to show it on hover. */
  label: string;
  /** xs 24 · sm 28 · md 32 (default) · lg 36. */
  size?: 'xs' | 'sm' | 'md' | 'lg';
  variant?: 'ghost' | 'secondary' | 'outline' | 'primary';
  /** Pressed / selected look. */
  active?: boolean;
  /** The icon. */
  children: ReactNode;
  ref?: Ref<HTMLButtonElement>;
}

/** Round icon-only button. Wrap with `Tooltip` for a richer hint. */
export function IconButton({
  label,
  size,
  variant,
  active = false,
  className,
  children,
  type = 'button',
  title,
  ...props
}: IconButtonProps) {
  return (
    <button
      type={type}
      aria-label={label}
      title={title}
      data-active={active || undefined}
      className={cn(
        iconButtonVariants({ variant, size }),
        active && variant !== 'primary' && 'bg-active text-fg',
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}
