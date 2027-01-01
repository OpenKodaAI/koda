import type { HTMLAttributes } from 'react';
import { cn } from '@/shared/lib/cn';

export type CodeTextProps = HTMLAttributes<HTMLElement>;

/** Inline monospace chip for paths, ids, commands and identifiers. */
export function CodeText({ className, ...props }: CodeTextProps) {
  return (
    <code
      className={cn(
        'rounded-xs border border-line bg-hover px-1 py-px font-mono text-[0.9em] break-words text-fg-secondary',
        className,
      )}
      {...props}
    />
  );
}
