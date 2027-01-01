import { Check } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/shared/lib/cn';

export interface StartTileProps {
  /** A mascot, or the outline of the one still to come. */
  figure: ReactNode;
  title: string;
  hint?: string;
  selected: boolean;
  onClick: () => void;
}

/** One way to start a new agent: the character, its name and its role. */
export function StartTile({ figure, title, hint, selected, onClick }: StartTileProps) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onClick}
      className={cn(
        'relative flex h-full w-full flex-col items-center gap-3 rounded-xl border px-3 pt-6 pb-4 text-center outline-none',
        'transition-colors duration-(--duration-fast) focus-visible:outline-2 focus-visible:outline-ring',
        selected
          ? 'border-fg-secondary bg-selected'
          : 'border-line bg-surface hover:border-line-strong hover:bg-hover',
      )}
    >
      <span className="flex size-18 items-center justify-center">{figure}</span>
      <span className="flex w-full min-w-0 flex-col gap-0.5">
        <span className="truncate text-sm font-medium">{title}</span>
        {hint ? <span className="truncate text-xs text-fg-muted">{hint}</span> : null}
      </span>
      {selected ? (
        <span className="absolute top-2.5 right-2.5 flex size-5 items-center justify-center rounded-full bg-accent text-accent-fg">
          <Check aria-hidden strokeWidth={2.5} className="size-3" />
        </span>
      ) : null}
    </button>
  );
}
