import type { ReactNode } from 'react';

export interface Figure {
  label: string;
  value: ReactNode;
  mono?: boolean;
}

/** The facts of a single item with their names: as many columns as fit. */
export function Figures({ items }: { items: (Figure | false | undefined)[] }) {
  const shown = items.filter((item): item is Figure => Boolean(item));
  if (shown.length === 0) return null;
  return (
    <dl className="grid grid-cols-[repeat(auto-fit,minmax(7rem,1fr))] gap-x-4 gap-y-3 pt-1.5">
      {shown.map(({ label, value, mono }) => (
        <div key={label} className="flex min-w-0 flex-col gap-0.5">
          <dt className="truncate text-xs text-fg-muted">{label}</dt>
          <dd
            className={
              mono
                ? 'truncate font-mono text-xs leading-5 text-fg'
                : 'truncate text-sm text-fg tabular'
            }
          >
            {value}
          </dd>
        </div>
      ))}
    </dl>
  );
}
