import { RadioGroup as RadixRadio } from 'radix-ui';
import { useId, type ReactNode } from 'react';
import { cn } from '@/shared/lib/cn';

export interface RadioOption<V extends string = string> {
  value: V;
  label: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  disabled?: boolean;
}

export interface RadioGroupProps<V extends string = string> {
  value?: V;
  defaultValue?: V;
  onValueChange?: (value: V) => void;
  options: RadioOption<V>[];
  /** `card` draws each option as a selectable tile with its description. */
  variant?: 'default' | 'card';
  orientation?: 'vertical' | 'horizontal';
  disabled?: boolean;
  name?: string;
  'aria-label'?: string;
  className?: string;
}

/** One choice among a few visible options. */
export function RadioGroup<V extends string = string>({
  value,
  defaultValue,
  onValueChange,
  options,
  variant = 'default',
  orientation = 'vertical',
  disabled,
  name,
  'aria-label': ariaLabel,
  className,
}: RadioGroupProps<V>) {
  const baseId = useId();
  const card = variant === 'card';

  return (
    <RadixRadio.Root
      value={value}
      defaultValue={defaultValue}
      onValueChange={(next) => onValueChange?.(next as V)}
      orientation={orientation}
      disabled={disabled}
      name={name}
      aria-label={ariaLabel}
      className={cn(
        'flex',
        orientation === 'vertical' ? 'flex-col' : 'flex-row flex-wrap',
        card ? 'gap-2 max-md:gap-1.5' : orientation === 'vertical' ? 'gap-2' : 'gap-4',
        card && orientation === 'horizontal' && '[&>*]:flex-1',
        className,
      )}
    >
      {options.map((option) => {
        const id = `${baseId}-${option.value}`;
        return (
          <label
            key={option.value}
            htmlFor={id}
            className={cn(
              'group/radio flex items-start gap-2.5',
              card &&
                'rounded-xl bg-surface p-3.5 ring-1 ring-inset ring-transparent transition-[background-color,box-shadow] duration-(--duration-fast) ease-out hover:bg-raised has-[[data-state=checked]]:bg-raised has-[[data-state=checked]]:ring-fg/70 max-md:px-3 max-md:py-2.5',
              option.disabled && 'opacity-50',
            )}
          >
            <span className="flex h-5 items-center">
              <RadixRadio.Item
                id={id}
                value={option.value}
                disabled={option.disabled}
                className={cn(
                  'flex size-4 shrink-0 items-center justify-center rounded-full border border-fg-faint bg-control',
                  'transition-colors duration-(--duration-fast) ease-out hover:border-ring',
                  'data-[state=checked]:border-accent data-[state=checked]:bg-accent',
                )}
              >
                <RadixRadio.Indicator className="block size-1.5 animate-scale-in rounded-full bg-accent-fg" />
              </RadixRadio.Item>
            </span>
            <span className="flex min-w-0 flex-col">
              <span className="flex items-center gap-1.5 text-sm text-fg [&_svg]:size-4 [&_svg]:text-fg-muted">
                {option.icon}
                {option.label}
              </span>
              {option.description ? (
                <span className="text-xs text-fg-muted">{option.description}</span>
              ) : null}
            </span>
          </label>
        );
      })}
    </RadixRadio.Root>
  );
}
