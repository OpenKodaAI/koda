import { Command } from 'cmdk';
import { Check } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/shared/lib/cn';

export interface PickerItemProps {
  /** Unique value; also what the search matches first. */
  value: string;
  keywords?: string[];
  icon?: ReactNode;
  children: ReactNode;
  /** Shows the check mark. */
  checked?: boolean;
  /** Quiet text on the right (a shortcut or a count). */
  hint?: ReactNode;
  onSelect: () => void;
}

/** One row of a `PickerPopover`: icon, label, quiet hint and a check when chosen. */
export function PickerItem({
  value,
  keywords,
  icon,
  children,
  checked,
  hint,
  onSelect,
}: PickerItemProps) {
  return (
    <Command.Item
      value={value}
      keywords={keywords}
      onSelect={onSelect}
      aria-checked={checked}
      className={cn(
        'flex h-control-md cursor-default items-center gap-2 rounded-sm px-2 text-sm text-fg select-none',
        'data-[selected=true]:bg-hover',
        checked && 'font-medium',
      )}
    >
      {icon ? (
        <span className="flex size-4 shrink-0 items-center justify-center">{icon}</span>
      ) : null}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {hint ? <span className="text-xs font-normal text-fg-muted tabular">{hint}</span> : null}
      <Check
        strokeWidth={2}
        aria-hidden
        className={cn('size-3.5 shrink-0 text-fg-secondary', checked ? 'opacity-100' : 'opacity-0')}
      />
    </Command.Item>
  );
}
