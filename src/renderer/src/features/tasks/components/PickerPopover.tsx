import { Command } from 'cmdk';
import { Search } from 'lucide-react';
import type { ReactElement, ReactNode } from 'react';
import { Popover } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';

export interface PickerPopoverProps {
  trigger: ReactElement;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Accessible name of the list. */
  label: string;
  searchPlaceholder: string;
  query: string;
  onQueryChange: (query: string) => void;
  /** Shown when nothing matches; omit when the list adds its own "Create…" row. */
  emptyText?: string;
  align?: 'start' | 'center' | 'end';
  /** `Command.Group` / `PickerItem` children. */
  children: ReactNode;
  className?: string;
}

/** Plain "contains" matching on the value and keywords; fuzzy matches read as noise here. */
function contains(value: string, search: string, keywords?: string[]): number {
  const q = search.trim().toLowerCase();
  if (!q) return 1;
  return [value, ...(keywords ?? [])].some((text) => text.toLowerCase().includes(q)) ? 1 : 0;
}

const groupHeading =
  '[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pt-1.5 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-2xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-fg-muted';

/**
 * A searchable property menu (Linear-style): search on top, grouped options below. Used by the
 * state and label pickers; filtering is cmdk's, so typing narrows every group at once.
 */
export function PickerPopover({
  trigger,
  open,
  onOpenChange,
  label,
  searchPlaceholder,
  query,
  onQueryChange,
  emptyText,
  align = 'start',
  children,
  className,
}: PickerPopoverProps) {
  return (
    <Popover
      trigger={trigger}
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) onQueryChange('');
      }}
      align={align}
      sideOffset={4}
      className={cn('w-64 overflow-hidden p-0', className)}
    >
      <Command loop label={label} filter={contains}>
        <div className="flex items-center gap-2 border-b border-line px-3">
          <Search strokeWidth={1.75} className="size-4 shrink-0 text-fg-muted" aria-hidden />
          <Command.Input
            value={query}
            onValueChange={onQueryChange}
            placeholder={searchPlaceholder}
            aria-label={searchPlaceholder}
            className="h-control-md min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-fg-faint"
          />
        </div>
        <Command.List
          className={cn(
            'max-h-[min(26rem,calc(var(--radix-popover-content-available-height)-3rem))] overflow-y-auto p-1',
            groupHeading,
          )}
        >
          {emptyText ? (
            <Command.Empty className="px-2 py-4 text-center text-xs text-fg-muted">
              {emptyText}
            </Command.Empty>
          ) : null}
          {children}
        </Command.List>
      </Command>
    </Popover>
  );
}
