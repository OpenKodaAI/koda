import { motion } from 'motion/react';
import { useId, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { spring } from '@/design-system/tokens';
import { cn } from '@/shared/lib/cn';
import { useReducedMotion } from '@/shared/preferences';
import { Tooltip } from './Tooltip';

export interface SegmentedOption<V extends string = string> {
  value: V;
  label: ReactNode;
  icon?: ReactNode;
  disabled?: boolean;
  /**
   * Why a disabled option is unavailable (e.g. "Coming soon"): shown as a tooltip on hover and
   * read with the option's name by screen readers.
   */
  disabledHint?: string;
}

export interface SegmentedControlProps<V extends string = string> {
  value: V;
  onValueChange: (value: V) => void;
  options: SegmentedOption<V>[];
  /** Same heights as the other controls: sm 28 · md 32 · lg 36. */
  size?: 'sm' | 'md' | 'lg';
  /** Stretch segments to fill the width. */
  fullWidth?: boolean;
  'aria-label'?: string;
  className?: string;
}

/** A row of mutually exclusive options with a capsule that slides under the chosen one. */
export function SegmentedControl<V extends string = string>({
  value,
  onValueChange,
  options,
  size = 'md',
  fullWidth = false,
  'aria-label': ariaLabel,
  className,
}: SegmentedControlProps<V>) {
  const layoutId = useId();
  const reduced = useReducedMotion();
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);

  const move = (from: number, step: number) => {
    const enabled = options.filter((option) => !option.disabled);
    if (enabled.length === 0) return;
    const current = enabled.findIndex((option) => option.value === options[from]?.value);
    const next = enabled[(current + step + enabled.length) % enabled.length];
    if (!next) return;
    onValueChange(next.value);
    buttons.current[options.indexOf(next)]?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') move(index, 1);
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') move(index, -1);
    else return;
    event.preventDefault();
  };

  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className={cn(
        'inline-flex max-w-full items-center overflow-x-auto rounded-full bg-hover p-0.5',
        {
          sm: 'h-control-sm touch:h-control-lg',
          md: 'h-control-md touch:h-control-lg',
          lg: 'h-control-lg',
        }[size],
        fullWidth && 'flex w-full',
        className,
      )}
    >
      {options.map((option, index) => {
        const selected = option.value === value;
        const hint = option.disabled ? option.disabledHint : undefined;
        const button = (
          <button
            key={option.value}
            ref={(node) => {
              buttons.current[index] = node;
            }}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected ? 0 : -1}
            disabled={option.disabled}
            onClick={() => onValueChange(option.value)}
            onKeyDown={(event) => onKeyDown(event, index)}
            className={cn(
              'relative flex h-full items-center justify-center gap-1.5 rounded-full font-medium whitespace-nowrap select-none',
              'transition-colors duration-(--duration-fast) ease-out disabled:opacity-50',
              "[&_svg:not([class*='size-'])]:size-3.5",
              size === 'sm'
                ? 'px-2.5 text-sm'
                : size === 'lg'
                  ? 'px-3.5 text-base'
                  : 'px-3 text-sm',
              fullWidth && 'flex-1',
              // The wrapper takes the hover so the tooltip shows on a disabled option.
              hint && 'pointer-events-none',
              selected ? 'text-fg' : 'text-fg-muted hover:text-fg',
            )}
          >
            {selected ? (
              <motion.span
                layoutId={layoutId}
                transition={reduced ? { duration: 0 } : spring.control}
                className="absolute inset-0 rounded-full bg-thumb light:shadow-sm"
              />
            ) : null}
            <span className="relative flex items-center gap-1.5">
              {option.icon}
              {option.label}
              {hint ? <span className="sr-only">{` (${hint})`}</span> : null}
            </span>
          </button>
        );
        if (!hint) return button;
        return (
          <Tooltip key={option.value} content={hint}>
            <span className={cn('flex h-full', fullWidth && 'flex-1')}>{button}</span>
          </Tooltip>
        );
      })}
    </div>
  );
}
