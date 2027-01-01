import { cva } from 'class-variance-authority';
import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react';
import { cn } from '@/shared/lib/cn';

const iconButtonVariants = cva(
  [
    'inline-flex shrink-0 items-center justify-center select-none',
    'transition-[background-color,color,border-color,transform,opacity] duration-(--duration-fast) ease-out',
    'active:scale-[0.94] disabled:pointer-events-none disabled:opacity-50',
    '[&_svg]:shrink-0',
  ],
  {
    variants: {
      variant: {
        ghost: 'text-fg-muted hover:bg-hover hover:text-fg',
        secondary: 'border border-line bg-hover text-fg-secondary hover:bg-active hover:text-fg',
        outline: 'border border-line-strong text-fg-secondary hover:bg-hover hover:text-fg',
        primary: 'bg-accent text-accent-fg shadow-sm hover:bg-accent-hover',
      },
      // Matches Button heights so icon and text buttons line up in a toolbar.
      size: {
        xs: "size-control-xs rounded-sm [&_svg:not([class*='size-'])]:size-3.5",
        sm: "size-control-sm rounded-md [&_svg:not([class*='size-'])]:size-4",
        md: "size-control-md rounded-md [&_svg:not([class*='size-'])]:size-4",
        lg: "size-control-lg rounded-lg [&_svg:not([class*='size-'])]:size-4.5",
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

/** Square icon-only button. Wrap with `Tooltip` for a richer hint. */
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
