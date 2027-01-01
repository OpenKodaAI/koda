import type { LucideIcon } from 'lucide-react';

export interface SubHeadingProps {
  icon: LucideIcon;
  children: string;
  count?: number;
}

/** A small label over a group of rows inside a section. */
export function SubHeading({ icon: Icon, children, count }: SubHeadingProps) {
  return (
    <h3 className="flex h-7 items-center gap-1.5 text-xs font-medium text-fg-muted">
      <Icon aria-hidden strokeWidth={1.75} className="size-3.5" />
      {children}
      {count ? <span className="font-normal tabular">{count}</span> : null}
    </h3>
  );
}
