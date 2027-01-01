import type { ReactNode } from 'react';
import { cn } from '@/shared/lib/cn';

export interface CatalogRowProps {
  tile: ReactNode;
  name: string;
  /** One line under the name; truncated. */
  description: ReactNode;
  /** Colours the description for a state that needs the user (expired token, server error). */
  tone?: 'warning' | 'danger';
  /** The row's single action, on the right. */
  action: ReactNode;
  /** Revealed on hover/focus next to the action (an overflow menu). */
  extra?: ReactNode;
  /** Opens the detail or the connect flow; the whole row is the hit area. */
  onOpen: () => void;
  /** Accessible name of the row button, when the name alone is not enough. */
  openLabel?: string;
}

/**
 * A catalog row in the "Connect apps" language: logo tile, name, one line of description and
 * exactly one action. No border, no badges; the hover layer is the only frame.
 */
export function CatalogRow({
  tile,
  name,
  description,
  tone,
  action,
  extra,
  onOpen,
  openLabel,
}: CatalogRowProps) {
  return (
    <div className="group relative -mx-2 flex min-w-0 items-center gap-3.5 rounded-xl px-2 py-2.5 transition-colors duration-(--duration-fast) hover:bg-hover">
      {tile}
      <div className="flex min-w-0 flex-1 flex-col">
        <button
          type="button"
          onClick={onOpen}
          aria-label={openLabel}
          className="truncate text-left text-base font-medium text-fg outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:outline-2 focus-visible:after:outline-ring"
        >
          {name}
        </button>
        <span
          className={cn(
            // Two lines when the column is narrow: nothing that matters is cut.
            'line-clamp-2 text-sm wrap-anywhere @4xl:line-clamp-1',
            tone === 'warning'
              ? 'text-warning'
              : tone === 'danger'
                ? 'text-danger'
                : 'text-fg-secondary',
          )}
        >
          {description}
        </span>
      </div>
      {extra ? (
        <span className="relative z-10 flex opacity-0 transition-opacity duration-(--duration-fast) group-focus-within:opacity-100 group-hover:opacity-100 has-[[data-state=open]]:opacity-100">
          {extra}
        </span>
      ) : null}
      <span className="relative z-10 flex shrink-0 items-center">{action}</span>
    </div>
  );
}
