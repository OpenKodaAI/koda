import type { HTMLAttributes, Ref } from 'react';
import { cn } from '@/shared/lib/cn';

export interface ButtonGroupProps extends HTMLAttributes<HTMLDivElement> {
  /** Join the buttons into one segmented shape (default) or just space them. */
  attached?: boolean;
  ref?: Ref<HTMLDivElement>;
}

/** Groups related buttons; attached groups share one capsule. */
export function ButtonGroup({ attached = true, className, ...props }: ButtonGroupProps) {
  return (
    <div
      role="group"
      className={cn(
        'inline-flex items-center',
        attached
          ? [
              // Two halves of one capsule: a hair of the page between them.
              'gap-px [&>*]:active:scale-100 [&>*:focus-visible]:z-10',
              '[&>*:not(:first-child)]:rounded-l-xs [&>*:not(:last-child)]:rounded-r-xs',
            ]
          : 'gap-1',
        className,
      )}
      {...props}
    />
  );
}
