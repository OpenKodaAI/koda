import { Switch as RadixSwitch } from 'radix-ui';
import { useId, type ComponentProps, type ReactNode } from 'react';
import { cn } from '@/shared/lib/cn';

export interface SwitchProps extends Omit<ComponentProps<typeof RadixSwitch.Root>, 'children'> {
  /** `sm` 16×28 for dense rows, `md` 20×36 (default). */
  size?: 'sm' | 'md';
  /** Optional inline label to the right. */
  label?: ReactNode;
}

/**
 * On/off toggle for settings that apply immediately. On is green (`success-solid`), off is a grey
 * track; the thumb is always white, so the state reads from position and colour together.
 */
export function Switch({ size = 'md', label, className, id, ...props }: SwitchProps) {
  const generated = useId();
  const switchId = id ?? generated;
  const control = (
    <RadixSwitch.Root
      id={switchId}
      className={cn(
        'group inline-flex shrink-0 items-center rounded-full p-0.5',
        'bg-track transition-[background-color,filter] duration-(--duration-base) ease-out',
        'hover:brightness-110 light:hover:brightness-95',
        'data-[state=checked]:bg-success-solid',
        'outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
        'disabled:pointer-events-none disabled:opacity-40',
        size === 'sm' ? 'h-4 w-7' : 'h-5 w-9',
        className,
      )}
      {...props}
    >
      <RadixSwitch.Thumb
        className={cn(
          'pointer-events-none block rounded-full bg-on-solid shadow-sm',
          'transition-transform duration-(--duration-base) ease-out',
          size === 'sm'
            ? 'size-3 data-[state=checked]:translate-x-3'
            : 'size-4 data-[state=checked]:translate-x-4',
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
