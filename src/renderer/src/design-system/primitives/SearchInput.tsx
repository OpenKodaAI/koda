import { Search, X } from 'lucide-react';
import type { KeyboardEvent } from 'react';
import { cn } from '@/shared/lib/cn';
import { Input, type InputProps } from './Input';
import { Kbd } from './Kbd';

export interface SearchInputProps extends Omit<InputProps, 'leading' | 'value' | 'type'> {
  value: string;
  onValueChange: (value: string) => void;
  /** Accessible name of the clear button. */
  clearLabel?: string;
  /** Shortcut hint shown while empty, e.g. `['mod', 'F']`. */
  kbd?: string[];
}

/** Text input with a search icon, a clear button and Esc-to-clear. */
export function SearchInput({
  value,
  onValueChange,
  clearLabel = 'Clear',
  kbd,
  size = 'md',
  trailing,
  onKeyDown,
  ...props
}: SearchInputProps) {
  return (
    <Input
      type="search"
      variant="pill"
      size={size}
      value={value}
      onChange={(event) => onValueChange(event.target.value)}
      onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
        onKeyDown?.(event);
        if (event.key === 'Escape' && value) {
          event.preventDefault();
          event.stopPropagation();
          onValueChange('');
        }
      }}
      leading={<Search strokeWidth={1.75} className={cn(size === 'sm' && 'size-3.5!')} />}
      trailing={
        <>
          {trailing}
          {value ? (
            <button
              type="button"
              aria-label={clearLabel}
              title={clearLabel}
              onClick={() => onValueChange('')}
              className="-mr-1.5 flex size-5 animate-scale-in items-center justify-center rounded-full text-fg-muted transition-colors duration-(--duration-fast) hover:bg-hover hover:text-fg"
            >
              <X strokeWidth={1.75} className="size-3.5!" />
            </button>
          ) : kbd ? (
            <Kbd keys={kbd} className="max-md:hidden" />
          ) : null}
        </>
      }
      className="[&::-webkit-search-cancel-button]:hidden"
      {...props}
    />
  );
}
