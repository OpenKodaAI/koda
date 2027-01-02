import { cva } from 'class-variance-authority';
import type { InputHTMLAttributes, ReactNode, Ref } from 'react';
import { cn } from '@/shared/lib/cn';
import { useField } from './Field';

/**
 * Shared frame of the controls that hold a choice or long text (Textarea, Select and Combobox
 * triggers): a quiet fill, and a thin edge while it has the keyboard.
 */
export const controlFrame = cva(
  [
    'w-full border border-transparent bg-control text-fg',
    'transition-[background-color,border-color] duration-(--duration-fast) ease-out',
    'has-[:disabled]:pointer-events-none has-[:disabled]:opacity-40',
  ],
  {
    variants: {
      invalid: { true: 'border-danger-line', false: '' },
      focus: {
        within: 'focus-within:border-ring',
        self: 'outline-none hover:bg-control-hover focus-visible:border-ring data-[state=open]:bg-control-hover',
      },
    },
    compoundVariants: [
      { invalid: true, focus: 'within', className: 'focus-within:border-danger' },
      { invalid: true, focus: 'self', className: 'focus-visible:border-danger' },
    ],
    defaultVariants: { invalid: false, focus: 'within' },
  },
);

/**
 * A box that is the field itself, with a plain `Textarea` and its buttons inside (the composer, a
 * comment). It answers the keyboard as a whole. White on white has no edge in the light theme, so
 * there the shadow draws it.
 */
export const fieldBox =
  'bg-surface transition-colors duration-(--duration-fast) focus-within:bg-raised light:focus-within:shadow-float';

/**
 * One metric set for every control that looks like a button with a value in it. Heights come from
 * the control tokens (sm 28 · md 32 · lg 36); text stays 13px so a field never reads smaller than
 * its label. Icons: 14px at sm, 16px above.
 */
export const controlSize = {
  sm: "h-control-sm gap-1.5 rounded-full px-3 text-sm [&_svg:not([class*='size-'])]:size-3.5",
  md: "h-control-md gap-2 rounded-full px-3.5 text-sm [&_svg:not([class*='size-'])]:size-4",
  lg: "h-control-lg gap-2 rounded-full px-4 text-base [&_svg:not([class*='size-'])]:size-4",
} as const;

/** A line to type on: the rule below it lights up, from where the text starts, with the keyboard. */
const lineFrame = cva(
  [
    'relative w-full border-b border-line-strong text-fg',
    'transition-[border-color] duration-(--duration-fast) ease-out',
    'after:pointer-events-none after:absolute after:inset-x-0 after:-bottom-px after:h-px after:origin-left after:scale-x-0 after:bg-fg/80',
    'after:transition-transform after:duration-(--duration-control) after:ease-control focus-within:after:scale-x-100',
    'has-[:disabled]:pointer-events-none has-[:disabled]:opacity-40',
  ],
  {
    variants: {
      invalid: { true: 'after:scale-x-100 after:bg-danger-mark', false: '' },
      size: {
        sm: "h-control-sm gap-1.5 text-sm [&_svg:not([class*='size-'])]:size-3.5",
        md: "h-control-md gap-2 text-sm [&_svg:not([class*='size-'])]:size-4",
        lg: "h-control-xl gap-2.5 text-base [&_svg:not([class*='size-'])]:size-4",
      },
    },
  },
);

export type ControlSize = keyof typeof controlSize;

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> {
  size?: ControlSize;
  /** `line` (default): a rule on the page. `pill`: a filled capsule, for search and for toolbars. */
  variant?: 'line' | 'pill';
  /** Icon or text before the value. */
  leading?: ReactNode;
  /** Icon, unit or action after the value. */
  trailing?: ReactNode;
  invalid?: boolean;
  /** Classes for the outer frame; `className` goes to the `<input>`. */
  containerClassName?: string;
  ref?: Ref<HTMLInputElement>;
}

/** Single-line text input with optional leading and trailing slots. */
export function Input({
  size = 'md',
  variant = 'line',
  leading,
  trailing,
  invalid,
  containerClassName,
  className,
  id,
  'aria-describedby': describedBy,
  ...props
}: InputProps) {
  const field = useField();
  const isInvalid = invalid ?? field?.invalid ?? false;

  return (
    <div
      className={cn(
        'flex min-w-0 items-center',
        variant === 'line'
          ? lineFrame({ invalid: isInvalid, size })
          : [controlFrame({ invalid: isInvalid }), controlSize[size]],
        containerClassName,
      )}
    >
      {leading ? <span className="flex shrink-0 items-center text-fg-muted">{leading}</span> : null}
      <input
        id={id ?? field?.id}
        aria-invalid={isInvalid || undefined}
        aria-describedby={describedBy ?? field?.describedBy}
        className={cn(
          'h-full min-w-0 flex-1 bg-transparent outline-none placeholder:text-fg-muted',
          className,
        )}
        {...props}
      />
      {trailing ? (
        <span className="flex shrink-0 items-center gap-1 text-fg-muted">{trailing}</span>
      ) : null}
    </div>
  );
}
