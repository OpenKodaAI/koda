import { Check, ChevronsUpDown } from 'lucide-react';
import { Select as RadixSelect } from 'radix-ui';
import { useState, type ReactNode, type Ref } from 'react';
import { cn } from '@/shared/lib/cn';
import { useField } from './Field';
import { controlFrame, controlSize, type ControlSize } from './Input';

export interface SelectOption<V extends string = string> {
  value: V;
  label: string;
  description?: string;
  /** Leading icon or avatar in the list, centred against the label and description. */
  icon?: ReactNode;
  /**
   * What the closed control shows instead of `icon`, when the list's icon would not fit the
   * control height (an `md` agent avatar in the list, `sm` in the trigger).
   */
  triggerIcon?: ReactNode;
  disabled?: boolean;
}

export interface SelectProps<V extends string = string> {
  value?: V;
  defaultValue?: V;
  onValueChange?: (value: V) => void;
  options: SelectOption<V>[];
  placeholder?: string;
  size?: ControlSize;
  /** `fill` (default): a capsule. `plain`: only the words until the pointer is there, for a row. */
  variant?: 'fill' | 'plain';
  invalid?: boolean;
  disabled?: boolean;
  id?: string;
  name?: string;
  'aria-label'?: string;
  className?: string;
  /** Classes for the floating list. */
  contentClassName?: string;
  ref?: Ref<HTMLButtonElement>;
}

/** Native-feeling dropdown for picking one value from a short list. */
export function Select<V extends string = string>({
  value,
  defaultValue,
  onValueChange,
  options,
  placeholder,
  size = 'md',
  variant = 'fill',
  invalid,
  disabled,
  id,
  name,
  'aria-label': ariaLabel,
  className,
  contentClassName,
  ref,
}: SelectProps<V>) {
  const field = useField();
  const isInvalid = invalid ?? field?.invalid ?? false;
  const [uncontrolled, setUncontrolled] = useState(defaultValue);
  const current = options.find((option) => option.value === (value ?? uncontrolled));

  return (
    <RadixSelect.Root
      value={value}
      defaultValue={defaultValue}
      onValueChange={(next) => {
        setUncontrolled(next as V);
        onValueChange?.(next as V);
      }}
      disabled={disabled}
      name={name}
    >
      <RadixSelect.Trigger
        ref={ref}
        id={id ?? field?.id}
        aria-label={ariaLabel}
        aria-invalid={isInvalid || undefined}
        aria-describedby={field?.describedBy}
        className={cn(
          controlFrame({ invalid: isInvalid, focus: 'self' }),
          controlSize[size],
          variant === 'plain' &&
            '-mr-3 w-auto bg-transparent px-3 hover:bg-hover data-[state=open]:bg-active',
          'group flex items-center justify-between text-left font-medium disabled:pointer-events-none disabled:opacity-40',
          'data-[placeholder]:text-fg-faint [&_svg]:shrink-0',
          className,
        )}
      >
        <span className="flex min-w-0 items-center gap-2 truncate [&_svg]:text-fg-muted">
          <RadixSelect.Value placeholder={placeholder}>
            {current ? (
              <span className="flex min-w-0 items-center gap-2 [&_svg:not(.km)]:size-4">
                {current.triggerIcon ?? current.icon}
                <span className="truncate">{current.label}</span>
              </span>
            ) : null}
          </RadixSelect.Value>
        </span>
        <RadixSelect.Icon asChild>
          <ChevronsUpDown strokeWidth={1.75} className="size-3.5! text-fg-faint" />
        </RadixSelect.Icon>
      </RadixSelect.Trigger>
      <RadixSelect.Portal>
        <RadixSelect.Content
          position="popper"
          sideOffset={4}
          className={cn(
            'z-50 max-h-(--radix-select-content-available-height) min-w-(--radix-select-trigger-width) origin-(--radix-select-content-transform-origin) animate-scale-in overflow-hidden rounded-xl bg-overlay text-fg shadow-md',
            contentClassName,
          )}
        >
          <RadixSelect.Viewport className="p-1">
            {options.map((option) => (
              <RadixSelect.Item
                key={option.value}
                value={option.value}
                disabled={option.disabled}
                className={cn(
                  // Same height, text size and icon column as the trigger, so the list reads as its continuation.
                  'relative flex min-h-control-md cursor-default items-center gap-2 rounded-lg py-1.5 pr-9 pl-2.5 text-sm text-fg outline-none select-none',
                  'data-[disabled]:opacity-50 data-[highlighted]:bg-hover data-[state=checked]:font-medium',
                )}
              >
                {option.icon ? (
                  <span className="flex shrink-0 items-center text-fg-muted [&_svg]:shrink-0 [&_svg:not(.km)]:size-4">
                    {option.icon}
                  </span>
                ) : null}
                <span className="flex min-w-0 flex-col">
                  <RadixSelect.ItemText>{option.label}</RadixSelect.ItemText>
                  {option.description ? (
                    <span className="text-xs font-normal text-fg-muted">{option.description}</span>
                  ) : null}
                </span>
                <RadixSelect.ItemIndicator className="absolute top-1/2 right-2.5 flex -translate-y-1/2 items-center text-fg-secondary">
                  <Check strokeWidth={2} className="size-3.5" />
                </RadixSelect.ItemIndicator>
              </RadixSelect.Item>
            ))}
          </RadixSelect.Viewport>
        </RadixSelect.Content>
      </RadixSelect.Portal>
    </RadixSelect.Root>
  );
}
