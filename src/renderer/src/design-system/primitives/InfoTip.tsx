import { Info } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/shared/lib/cn';
import { Tooltip, TooltipProvider } from './Tooltip';

export interface InfoTipProps {
  /** The explanation: one or two short sentences. Nothing is drawn when it is empty. */
  children: ReactNode;
  side?: 'top' | 'right' | 'bottom' | 'left';
  className?: string;
}

/**
 * The explanation of a label, one step away: a quiet mark that opens on hover, focus or a tap.
 * In a row (`group/tip` with `data-tip-host`) the mark shows with the pointer or the keyboard on it.
 * The text stays in the page for a screen reader. Never put a warning, an error or the only
 * description of a risk in it: those stay in sight.
 */
export function InfoTip({ children, side = 'top', className }: InfoTipProps) {
  const { t } = useTranslation('common');
  const id = useId();
  const [open, setOpen] = useState(false);
  if (children === null || children === undefined || children === '') return null;

  return (
    // Its own provider: a mark opens sooner than the name of a button does.
    <TooltipProvider delayDuration={120}>
      <Tooltip
        content={children}
        side={side}
        delayDuration={120}
        open={open}
        onOpenChange={setOpen}
      >
        <button
          type="button"
          data-info-tip=""
          aria-label={t('actions.explain')}
          aria-describedby={id}
          // A tap has no hover, and a mouse press closes a tooltip: the click opens it again.
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            setOpen(true);
          }}
          className={cn(
            'touch-target relative inline-flex size-4 shrink-0 items-center justify-center rounded-full text-fg-muted opacity-70 transition-opacity duration-(--duration-fast)',
            // In a row it waits for the pointer or the keyboard, so a list of rows is only its words.
            'group-focus-within/tip:opacity-70! group-hover/tip:opacity-70! in-data-tip-host:opacity-0 [@media(hover:none)]:opacity-70!',
            'before:absolute before:-inset-1 before:content-[""] hover:opacity-100 focus-visible:opacity-100',
            className,
          )}
        >
          <Info aria-hidden strokeWidth={1.75} className="size-3.5" />
        </button>
      </Tooltip>
      <span id={id} className="sr-only">
        {children}
      </span>
    </TooltipProvider>
  );
}
