import { useId, useState, type KeyboardEvent } from 'react';
import { cn } from '@/shared/lib/cn';
import { useField } from './Field';
import { controlFrame } from './Input';
import { Tag } from './Tag';

export interface TagInputProps {
  value: string[];
  onValueChange: (value: string[]) => void;
  placeholder?: string;
  /** Maximum number of tags; further entries are ignored. */
  max?: number;
  /** Return false to reject an entry. */
  validate?: (tag: string) => boolean;
  /** Accessible name of each chip's remove button; receives the tag. */
  removeLabel?: (tag: string) => string;
  invalid?: boolean;
  disabled?: boolean;
  id?: string;
  'aria-label'?: string;
  className?: string;
}

/** Chips plus a text entry. Enter or comma adds; Backspace on empty removes the last chip. */
export function TagInput({
  value,
  onValueChange,
  placeholder,
  max,
  validate,
  removeLabel = (tag) => `Remove ${tag}`,
  invalid,
  disabled,
  id,
  'aria-label': ariaLabel,
  className,
}: TagInputProps) {
  const field = useField();
  const generated = useId();
  const inputId = id ?? field?.id ?? generated;
  const isInvalid = invalid ?? field?.invalid ?? false;
  const [draft, setDraft] = useState('');

  const commit = (raw: string) => {
    const tags = raw
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);
    let next = value;
    for (const tag of tags) {
      if (next.includes(tag)) continue;
      if (max !== undefined && next.length >= max) break;
      if (validate && !validate(tag)) continue;
      next = [...next, tag];
    }
    if (next !== value) onValueChange(next);
    setDraft('');
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if ((event.key === 'Enter' || event.key === ',') && draft.trim()) {
      event.preventDefault();
      commit(draft);
    } else if (event.key === 'Backspace' && draft === '' && value.length > 0) {
      onValueChange(value.slice(0, -1));
    }
  };

  return (
    <div
      className={cn(
        controlFrame({ invalid: isInvalid }),
        'flex min-h-control-md flex-wrap items-center gap-1 px-1.5 py-0.75 text-sm',
        disabled && 'pointer-events-none opacity-50',
        className,
      )}
    >
      {value.map((tag) => (
        <Tag
          key={tag}
          onRemove={() => onValueChange(value.filter((item) => item !== tag))}
          removeLabel={removeLabel(tag)}
        >
          {tag}
        </Tag>
      ))}
      <input
        id={inputId}
        value={draft}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-invalid={isInvalid || undefined}
        aria-describedby={field?.describedBy}
        placeholder={value.length === 0 ? placeholder : undefined}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={onKeyDown}
        onBlur={() => draft.trim() && commit(draft)}
        onPaste={(event) => {
          const text = event.clipboardData.getData('text');
          if (text.includes(',')) {
            event.preventDefault();
            commit(draft + text);
          }
        }}
        className="h-5 min-w-20 flex-1 bg-transparent px-1 outline-none placeholder:text-fg-faint"
      />
    </div>
  );
}
