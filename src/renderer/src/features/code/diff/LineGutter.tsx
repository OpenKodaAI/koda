import { Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/shared/lib/cn';

export interface LineGutterProps {
  number?: number;
  /** Shows the hover "+" that opens a review note on this line. */
  onAddNote?: () => void;
  className?: string;
}

/** A line-number cell; on row hover it offers a "+" to add a review note. */
export function LineGutter({ number, onAddNote, className }: LineGutterProps) {
  const { t } = useTranslation('code');
  return (
    <span
      className={cn(
        'relative block pr-2 text-right font-mono text-xs leading-5 text-fg-secondary tabular select-none',
        className,
      )}
    >
      {number ?? ''}
      {onAddNote && number !== undefined ? (
        <button
          type="button"
          aria-label={t('diff.addNoteOn', { line: number })}
          onClick={onAddNote}
          className="absolute top-0.5 -right-2.5 z-10 flex size-4 scale-90 items-center justify-center rounded-xs bg-info text-canvas opacity-0 shadow-sm transition-[opacity,transform] duration-(--duration-fast) group-hover/row:scale-100 group-hover/row:opacity-100 focus-visible:opacity-100"
        >
          <Plus strokeWidth={2.5} className="size-3" />
        </button>
      ) : null}
    </span>
  );
}
