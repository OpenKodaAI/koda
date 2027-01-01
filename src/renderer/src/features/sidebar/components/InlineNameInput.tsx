import { useEffect, useRef, useState } from 'react';

export interface InlineNameInputProps {
  initial: string;
  label: string;
  onCommit: (name: string) => void;
  onCancel: () => void;
}

/** Borderless text field used to rename or name a section in place. Enter saves, Esc cancels. */
export function InlineNameInput({ initial, label, onCommit, onCancel }: InlineNameInputProps) {
  const [value, setValue] = useState(initial);
  const commit = () => (value.trim() ? onCommit(value) : onCancel());
  // Menus restore focus to their trigger as they close; ignore that first blur and take it back.
  const mountedAt = useRef(0);
  useEffect(() => {
    mountedAt.current = performance.now();
  }, []);

  return (
    <input
      autoFocus
      aria-label={label}
      value={value}
      onChange={(event) => setValue(event.target.value)}
      onFocus={(event) => event.target.select()}
      onBlur={(event) => {
        if (performance.now() - mountedAt.current < 400) {
          const input = event.currentTarget;
          requestAnimationFrame(() => input.focus());
          return;
        }
        commit();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') commit();
        if (event.key === 'Escape') onCancel();
        event.stopPropagation();
      }}
      className="h-6 min-w-0 flex-1 rounded-sm border border-line-strong bg-surface px-1.5 text-xs font-medium text-fg outline-none focus:ring-2 focus:ring-ring"
    />
  );
}
