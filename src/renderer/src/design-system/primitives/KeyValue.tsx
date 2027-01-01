import type { ReactNode } from 'react';
import { cn } from '@/shared/lib/cn';

export interface KeyValueItem {
  label: ReactNode;
  value: ReactNode;
  /** Monospace value (ids, paths, hashes). */
  mono?: boolean;
}

export interface KeyValueProps {
  items: KeyValueItem[];
  /** Hairlines between rows. */
  divided?: boolean;
  /** Fixed width for the label column, e.g. `w-32`; default splits by content. */
  labelClassName?: string;
  className?: string;
}

/** Definition list: muted label left, value right. */
export function KeyValue({ items, divided = false, labelClassName, className }: KeyValueProps) {
  return (
    <dl className={cn('flex flex-col', divided && 'divide-y divide-line', className)}>
      {items.map((item, index) => (
        <div key={index} className="flex min-h-row items-center justify-between gap-4 py-1">
          <dt className={cn('shrink-0 text-sm text-fg-muted', labelClassName)}>{item.label}</dt>
          <dd
            className={cn(
              'min-w-0 truncate text-right text-sm text-fg',
              item.mono && 'font-mono text-xs',
            )}
          >
            {item.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}
