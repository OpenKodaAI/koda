import { cva, type VariantProps } from 'class-variance-authority';
import { Slot } from 'radix-ui';
import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react';
import { cn } from '@/shared/lib/cn';
import { Kbd } from './Kbd';
import { Spinner } from './Spinner';

export const buttonVariants = cva(
  [
    'relative inline-flex shrink-0 items-center justify-center font-medium whitespace-nowrap select-none',
    'transition-[background-color,color,border-color,box-shadow,transform,opacity] duration-(--duration-fast) ease-out',
    'active:scale-[0.97] disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50',
    "[&_svg]:shrink-0 [&_svg:not([class*='size-']):not(.km)]:size-4",
  ],
  {
    variants: {
      variant: {
        primary: 'bg-accent text-accent-fg shadow-sm hover:bg-accent-hover',
        secondary: 'border border-line bg-hover text-fg hover:bg-active',
        ghost: 'text-fg-secondary hover:bg-hover hover:text-fg',
        outline: 'border border-line-strong text-fg hover:bg-hover',
        danger: 'border border-danger-line bg-danger-soft text-danger hover:bg-danger/16',
      },
      // Same heights and radii as the field controls (see `controlSize` in Input).
      size: {
        xs: "h-control-xs gap-1 rounded-sm px-2 text-xs [&_svg:not([class*='size-'])]:size-3.5",
        sm: 'h-control-sm gap-1.5 rounded-md px-2.5 text-sm',
        md: 'h-control-md gap-1.5 rounded-md px-3 text-sm',
        lg: 'h-control-lg gap-2 rounded-lg px-4 text-base',
      },
    },
    defaultVariants: { variant: 'secondary', size: 'md' },
  },
);

export type ButtonVariant = NonNullable<VariantProps<typeof buttonVariants>['variant']>;
export type ButtonSize = NonNullable<VariantProps<typeof buttonVariants>['size']>;

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Leading icon. */
  icon?: ReactNode;
  /** Trailing icon. */
  iconRight?: ReactNode;
  /** Replaces the leading icon with a spinner and disables the button. */
  loading?: boolean;
  /** Shortcut hint shown at the end, e.g. `['mod', 'enter']`. */
  kbd?: string[];
  /** Render the single child element (e.g. a router link) with button styling. */
  asChild?: boolean;
  ref?: Ref<HTMLButtonElement>;
}

/** The standard text button. */
export function Button({
  variant,
  size,
  icon,
  iconRight,
  loading = false,
  kbd,
  asChild = false,
  disabled,
  className,
  children,
  type,
  ...props
}: ButtonProps) {
  const Component = asChild ? Slot.Root : 'button';
  const leading = loading ? <Spinner size={size === 'xs' ? 12 : 14} /> : icon;

  return (
    <Component
      className={cn(buttonVariants({ variant, size }), className)}
      disabled={asChild ? undefined : disabled || loading}
      aria-disabled={asChild && (disabled || loading) ? true : undefined}
      aria-busy={loading || undefined}
      type={asChild ? undefined : (type ?? 'button')}
      {...props}
    >
      {leading}
      <Slot.Slottable>{children}</Slot.Slottable>
      {iconRight}
      {kbd ? (
        <Kbd
          keys={kbd}
          bare
          className={cn('ml-0.5 text-current opacity-60', size === 'xs' && 'text-2xs')}
        />
      ) : null}
    </Component>
  );
}
