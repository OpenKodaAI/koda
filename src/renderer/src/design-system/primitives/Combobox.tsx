import { Command } from 'cmdk';
import { Check, ChevronsUpDown, Search } from 'lucide-react';
import { Popover } from 'radix-ui';
import { useState, type Ref } from 'react';
import { cn } from '@/shared/lib/cn';
import { useField } from './Field';
import { floatingMotion, floatingSurface } from './floating';
import { controlFrame, controlSize, type ControlSize } from './Input';
import type { SelectOption } from './Select';

export interface ComboboxProps<V extends string = string> {
  value?: V;
  onValueChange: (value: V) => void;
  options: SelectOption<V>[];
  placeholder?: string;
  searchPlaceholder?: string;
  /** Shown when the search matches nothing. */
  emptyText?: string;
  size?: ControlSize;
  /** `fill` (default): a capsule. `plain`: only the words until the pointer is there, for a row. */
  variant?: 'fill' | 'plain';
  invalid?: boolean;
  disabled?: boolean;
  id?: string;
  'aria-label'?: string;
  className?: string;
  contentClassName?: string;
  ref?: Ref<HTMLButtonElement>;
}

/** Searchable single select for long option lists. */
export function Combobox<V extends string = string>({
  value,
  onValueChange,
  options,
  placeholder,
  searchPlaceholder = 'Search…',
  emptyText = 'No results',
  size = 'md',
  variant = 'fill',
  invalid,
  disabled,
  id,
  'aria-label': ariaLabel,
  className,
  contentClassName,
  ref,
}: ComboboxProps<V>) {
  const field = useField();
  const isInvalid = invalid ?? field?.invalid ?? false;
  const [open, setOpen] = useState(false);
  const current = options.find((option) => option.value === value);

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        ref={ref}
        id={id ?? field?.id}
        disabled={disabled}
        role="combobox"
        aria-expanded={open}
        aria-label={ariaLabel}
        aria-invalid={isInvalid || undefined}
        aria-describedby={field?.describedBy}
        className={cn(
          controlFrame({ invalid: isInvalid, focus: 'self' }),
          controlSize[size],
          variant === 'plain' &&
            'w-auto bg-transparent px-3 hover:bg-hover data-[state=open]:bg-active',
          'flex items-center justify-between text-left font-medium disabled:pointer-events-none disabled:opacity-50',
          className,
        )}
      >
        <span
          className={cn(
            'flex min-w-0 items-center gap-2 truncate [&_svg]:shrink-0 [&_svg]:text-fg-muted',
            !current && 'text-fg-muted',
          )}
        >
          {current ? (current.triggerIcon ?? current.icon) : null}
          {current?.label ?? placeholder}
        </span>
        <ChevronsUpDown strokeWidth={1.75} className="size-3.5 shrink-0 text-fg-muted" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={4}
          className={cn(
            floatingSurface,
            floatingMotion,
            'w-(--radix-popover-trigger-width) min-w-64 origin-(--radix-popover-content-transform-origin) overflow-hidden',
            contentClassName,
          )}
        >
          <Command loop>
            <div className="flex items-center gap-2 px-3 pt-1">
              <Search strokeWidth={1.75} className="size-4 shrink-0 text-fg-muted" />
              <Command.Input
                placeholder={searchPlaceholder}
                className="h-control-md min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-fg-muted"
              />
            </div>
            <Command.List className="max-h-64 overflow-y-auto p-1">
              <Command.Empty className="px-2 py-4 text-center text-xs text-fg-muted">
                {emptyText}
              </Command.Empty>
              {options.map((option) => (
                <Command.Item
                  key={option.value}
                  value={option.value}
                  keywords={[option.label, option.description ?? '']}
                  disabled={option.disabled}
                  onSelect={() => {
                    onValueChange(option.value);
                    setOpen(false);
                  }}
                  className={cn(
                    'flex min-h-control-md cursor-default gap-2 rounded-lg px-2 py-1.5 text-sm text-fg select-none',
                    'data-[disabled=true]:opacity-50 data-[selected=true]:bg-hover [&_svg]:shrink-0 [&_svg:not(.km)]:size-4',
                    // Icons and avatars sit centred against the label and its description.
                    'items-center',
                    option.value === value && 'font-medium',
                  )}
                >
                  {option.icon ? (
                    <span className="flex shrink-0 items-center text-fg-muted">{option.icon}</span>
                  ) : null}
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate">{option.label}</span>
                    {option.description ? (
                      <span className="text-xs font-normal text-fg-muted">
                        {option.description}
                      </span>
                    ) : null}
                  </span>
                  <Check
                    strokeWidth={1.75}
                    className={cn(
                      'size-3.5! text-fg-secondary',
                      option.value === value ? 'opacity-100' : 'opacity-0',
                    )}
                  />
                </Command.Item>
              ))}
            </Command.List>
          </Command>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
