import { ChevronDown } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button, Menu, MenuCheckboxItem, MenuLabel } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';

export interface FilterOption {
  value: string;
  label: string;
  icon?: ReactNode;
}

export interface FilterMenuProps {
  label: string;
  options: FilterOption[];
  selected: string[];
  onToggle: (value: string) => void;
}

/** Dropdown chip that toggles values of one filter; shows how many are on. */
export function FilterMenu({ label, options, selected, onToggle }: FilterMenuProps) {
  const active = selected.length > 0;
  return (
    <Menu
      trigger={
        <Button
          size="sm"
          variant="ghost"
          iconRight={<ChevronDown strokeWidth={1.75} className="size-3.5 text-fg-muted" />}
          className={cn(active && 'bg-selected text-fg')}
        >
          {label}
          {active ? (
            <span className="rounded-xs bg-active px-1 text-2xs tabular">{selected.length}</span>
          ) : null}
        </Button>
      }
      className="min-w-52"
    >
      <MenuLabel>{label}</MenuLabel>
      {options.map((option) => (
        <MenuCheckboxItem
          key={option.value}
          checked={selected.includes(option.value)}
          onCheckedChange={() => onToggle(option.value)}
        >
          <span className="flex min-w-0 items-center gap-2">
            {option.icon}
            <span className="truncate">{option.label}</span>
          </span>
        </MenuCheckboxItem>
      ))}
    </Menu>
  );
}
