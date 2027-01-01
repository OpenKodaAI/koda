import { Switch as RadixSwitch } from 'radix-ui';
import { useId, type ComponentProps, type ReactNode } from 'react';
import { cn } from '@/shared/lib/cn';

export interface SwitchProps extends Omit<ComponentProps<typeof RadixSwitch.Root>, 'children'> {
  /** `sm` 16×28 for dense rows, `md` 20×34 (default). */
  size?: 'sm' | 'md';
  /** Optional inline label to the right. */
  label?: ReactNode;
}

/**
 * On/off toggle for settings that apply immediately. On is the inverse of the page with a dark knob,
 * off is a grey track. While it is held, the knob stretches towards where it is going.
 */
export function Switch({ size = 'md', label, className, id, ...props }: SwitchProps) {
  const generated = useId();
  const switchId = id ?? generated;
  const control = (
    <RadixSwitch.Root
      id={switchId}
      className={cn(
        'group/switch touch-target relative inline-flex shrink-0 items-center rounded-full p-0.5',
        'bg-track transition-colors duration-(--duration-control) ease-control',
        'data-[state=checked]:bg-accent',
        'outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
        'disabled:pointer-events-none disabled:opacity-40',
        size === 'sm' ? 'h-4 w-7' : 'h-5 w-8.5',
        // The switch of a phone has the same shape, half as large again.
        'touch:scale-125',
        className,
      )}
      {...props}
    >
      <RadixSwitch.Thumb
        className={cn(
          'pointer-events-none block rounded-full bg-track-knob data-[state=checked]:bg-accent-fg',
          'transition-[translate,width,background-color] duration-(--duration-control) ease-control',
          size === 'sm'
            ? 'size-3 group-active/switch:w-3.5 data-[state=checked]:translate-x-3 group-active/switch:data-[state=checked]:translate-x-2.5'
            : 'size-4 group-active/switch:w-5 data-[state=checked]:translate-x-3.5 group-active/switch:data-[state=checked]:translate-x-2.5',
        )}
      />
    </RadixSwitch.Root>
  );
  if (!label) return control;
  return (
    <div className="inline-flex items-center gap-2">
      {control}
      <label htmlFor={switchId} className="text-sm text-fg-secondary">
        {label}
      </label>
    </div>
  );
}
