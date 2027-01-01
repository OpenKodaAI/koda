import { ChevronRight } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { Collapse } from '@/design-system/motion';
import { cn } from '@/shared/lib/cn';

export interface StatusRowProps {
  /** The name of an item that the bar draws as a lone glyph. */
  label?: string;
  description?: string;
  tooltip?: string;
  /** What the item's popover would show. */
  details?: ReactNode;
  children: ReactNode;
}

/** A status item inside the System popover: one line that unfolds its details in place. */
export function StatusRow({ label, description, tooltip, details, children }: StatusRowProps) {
  const [open, setOpen] = useState(false);
  const descriptionId = useId();

  return (
    <div>
      <button
        type="button"
        title={tooltip}
        aria-expanded={details ? open : undefined}
        aria-describedby={description ? descriptionId : undefined}
        onClick={() => setOpen((now) => !now)}
        className="flex h-row w-full items-center gap-2.5 rounded-md px-2.5 text-left text-sm text-fg-secondary transition-colors duration-(--duration-fast) outline-none hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-4 [&_svg]:shrink-0"
      >
        {children}
        {label ? <span>{label}</span> : null}
        {description ? (
          <span id={descriptionId} hidden>
            {description}
          </span>
        ) : null}
        {details ? (
          <ChevronRight
            aria-hidden
            strokeWidth={2}
            className={cn(
              'ml-auto size-3.5! text-fg-faint transition-transform duration-(--duration-base) ease-out',
              open && 'rotate-90',
            )}
          />
        ) : null}
      </button>
      {details ? <Collapse open={open}>{details}</Collapse> : null}
    </div>
  );
}
