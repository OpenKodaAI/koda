import { useState, type ButtonHTMLAttributes, type Ref } from 'react';
import { RingProgress, Tooltip } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { UnknownRing } from './UnknownRing';

export interface ContextTriggerProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  ratio?: number;
  percent?: number;
  /** Hover hint; hidden while the breakdown is open. */
  tooltip: string;
  open: boolean;
  ref?: Ref<HTMLButtonElement>;
}

/**
 * The composer's context control: ring + share used, with a hint on hover. Forwards the props a
 * popover trigger passes, so it can sit inside both a tooltip and a popover.
 */
export function ContextTrigger({
  ratio,
  percent,
  tooltip,
  open,
  className,
  ref,
  ...props
}: ContextTriggerProps) {
  const [hint, setHint] = useState(false);
  return (
    <Tooltip content={tooltip} open={!open && hint} onOpenChange={setHint}>
      <button
        ref={ref}
        type="button"
        {...props}
        className={cn(
          'flex h-control-md cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs text-fg-muted tabular',
          'transition-colors duration-(--duration-fast) hover:bg-hover hover:text-fg',
          'data-[state=open]:bg-active data-[state=open]:text-fg',
          className,
        )}
      >
        {ratio === undefined || percent === undefined ? (
          <UnknownRing />
        ) : (
          <>
            <RingProgress value={ratio} size={16} strokeWidth={2.25} />
            {percent}%
          </>
        )}
      </button>
    </Tooltip>
  );
}
