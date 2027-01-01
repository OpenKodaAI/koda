import { cva, type VariantProps } from 'class-variance-authority';
import { Slot } from 'radix-ui';
import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react';
import { cn } from '@/shared/lib/cn';
import { Kbd } from './Kbd';
import { Spinner } from './Spinner';

export const buttonVariants = cva(
  [
    'touch-target relative inline-flex shrink-0 items-center justify-center rounded-full font-medium whitespace-nowrap select-none',
    'transition-[background-color,color,transform,opacity] duration-(--duration-press) ease-press',
    'active:scale-[0.97] disabled:pointer-events-none disabled:opacity-40 aria-disabled:pointer-events-none aria-disabled:opacity-40',
    "[&_svg]:shrink-0 [&_svg:not([class*='size-']):not(.km)]:size-4",
  ],
  {
    variants: {
      variant: {
        /** The inverse of the page. One in sight: the step that most people will take. */
        primary: 'bg-accent text-accent-fg hover:bg-accent-hover',
        secondary: 'bg-control text-fg hover:bg-control-hover active:bg-control-press',
        ghost: 'text-fg-muted hover:bg-hover hover:text-fg',
        outline: 'bg-control text-fg hover:bg-control-hover active:bg-control-press',
        /** The words are red, the button is not: it must not call for the click. */
        danger: 'bg-control text-danger hover:bg-control-hover active:bg-control-press',
      },
      // Same heights as the field controls (see `controlSize` in Input).
      size: {
        xs: "h-control-xs gap-1 px-2.5 text-xs [&_svg:not([class*='size-'])]:size-3.5",
        sm: "h-control-sm gap-1.5 px-3 text-sm [&_svg:not([class*='size-']):not(.km)]:size-3.5",
        md: 'h-control-md gap-1.5 px-3.5 text-sm',
        lg: 'h-control-lg gap-2 px-5 text-base',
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
  /** On a phone only the icon shows; the words stay its accessible name. Needs an `icon`. */
  compact?: boolean;
  /** Render the single child element (e.g. a router link) with button styling. */
  asChild?: boolean;
  ref?: Ref<HTMLButtonElement>;
}

/** The standard text button: a capsule. */
export function Button({
  variant,
  size,
  icon,
  iconRight,
  loading = false,
  kbd,
  compact = false,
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
      className={cn(
        buttonVariants({ variant, size }),
        compact && 'max-md:aspect-square max-md:gap-0 max-md:px-0 max-md:[font-size:0]',
        className,
      )}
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
          className={cn(
            'ml-0.5 text-current opacity-60 max-md:hidden',
            size === 'xs' && 'text-2xs',
          )}
        />
      ) : null}
    </Component>
  );
}
