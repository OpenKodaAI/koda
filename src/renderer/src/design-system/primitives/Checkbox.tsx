import { Minus } from 'lucide-react';
import { Checkbox as RadixCheckbox } from 'radix-ui';
import { useId, type ComponentProps, type ReactNode } from 'react';
import { cn } from '@/shared/lib/cn';
import { Tick } from './Tick';

export interface CheckboxProps extends Omit<ComponentProps<typeof RadixCheckbox.Root>, 'children'> {
  label?: ReactNode;
  description?: ReactNode;
}

/** Checkbox with optional label and description. Supports `checked="indeterminate"`. */
export function Checkbox({ label, description, className, id, ...props }: CheckboxProps) {
  const generated = useId();
  const boxId = id ?? generated;
  const box = (
    <RadixCheckbox.Root
      id={boxId}
      className={cn(
        'peer touch-target relative flex size-4 shrink-0 items-center justify-center rounded-[5px] border border-fg-faint bg-control touch:size-5',
        'transition-[background-color,border-color,scale] duration-(--duration-press) ease-press hover:border-ring active:scale-90',
        'data-[state=checked]:border-accent data-[state=checked]:bg-accent data-[state=checked]:text-accent-fg',
        'data-[state=indeterminate]:border-accent data-[state=indeterminate]:bg-accent data-[state=indeterminate]:text-accent-fg',
        'disabled:pointer-events-none disabled:opacity-40',
        className,
      )}
      {...props}
    >
      <RadixCheckbox.Indicator className="group flex items-center justify-center">
        <Tick size={11} className="group-data-[state=indeterminate]:hidden" />
        <Minus strokeWidth={2.5} className="hidden size-3 group-data-[state=indeterminate]:block" />
      </RadixCheckbox.Indicator>
    </RadixCheckbox.Root>
  );
  if (!label) return box;
  return (
    <div className="flex items-start gap-2">
      <span className="flex h-5 items-center">{box}</span>
      <div className="flex flex-col">
        <label htmlFor={boxId} className="text-sm text-fg peer-disabled:opacity-40">
          {label}
        </label>
        {description ? <span className="text-xs text-fg-muted">{description}</span> : null}
      </div>
    </div>
  );
}
