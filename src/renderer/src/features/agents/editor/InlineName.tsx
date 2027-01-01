import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/shared/lib/cn';

export interface InlineNameProps {
  value: string;
  onChange: (value: string) => void;
}

/** The agent name as a heading that turns into an input on click; Enter commits, Esc cancels. */
export function InlineName({ value, onChange }: InlineNameProps) {
  const { t } = useTranslation('agents');
  const [editing, setEditing] = useState<string | null>(null);

  if (editing !== null) {
    const commit = () => {
      if (editing.trim()) onChange(editing.trim());
      setEditing(null);
    };
    return (
      <input
        autoFocus
        aria-label={t('identity.name')}
        value={editing}
        maxLength={40}
        onChange={(event) => setEditing(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') commit();
          if (event.key === 'Escape') setEditing(null);
        }}
        className="h-8 w-56 rounded-md border border-line-strong bg-surface px-2 text-xl font-semibold tracking-tight outline-none"
      />
    );
  }

  return (
    <button
      type="button"
      title={t('editor.rename')}
      onClick={() => setEditing(value)}
      className={cn(
        '-mx-2 h-8 max-w-80 min-w-12 shrink-0 truncate rounded-md px-2 text-left text-xl font-semibold tracking-tight',
        'transition-colors duration-(--duration-fast) hover:bg-hover focus-visible:outline-2 focus-visible:outline-ring',
      )}
    >
      {value}
    </button>
  );
}
