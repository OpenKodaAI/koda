import type { HTMLAttributes, Ref } from 'react';
import { cn } from '@/shared/lib/cn';

export interface ButtonGroupProps extends HTMLAttributes<HTMLDivElement> {
  /** Join the buttons into one segmented shape (default) or just space them. */
  attached?: boolean;
  ref?: Ref<HTMLDivElement>;
}

/** Groups related buttons; attached groups share borders and outer radius. */
export function ButtonGroup({ attached = true, className, ...props }: ButtonGroupProps) {
  return (
    <div
      role="group"
      className={cn(
        'inline-flex items-center',
        attached
          ? [
              '[&>*]:active:scale-100 [&>*:focus-visible]:z-10',
              '[&>*:not(:first-child)]:-ml-px [&>*:not(:first-child)]:rounded-l-none',
              '[&>*:not(:last-child)]:rounded-r-none',
            ]
          : 'gap-1',
        className,
      )}
      {...props}
    />
  );
}
