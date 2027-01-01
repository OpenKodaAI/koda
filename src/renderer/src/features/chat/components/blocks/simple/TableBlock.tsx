import { useScrollFocusable } from '@/shared/hooks/use-scroll-focusable';
import { BlockCard } from '../BlockCard';
import type { BlockOf } from '../types';

export interface TableBlockProps {
  block: BlockOf<'table'>;
}

/** Compact table: sticky header, no zebra, scrolls both ways, caption below. */
export function TableBlock({ block }: TableBlockProps) {
  const [scroller, tabIndex] = useScrollFocusable<HTMLDivElement>();
  return (
    <figure className="flex w-full min-w-0 flex-col gap-1.5">
      <BlockCard>
        <div ref={scroller} tabIndex={tabIndex} className="max-h-80 overflow-auto">
          <table className="w-full border-separate border-spacing-0 text-sm">
            <thead>
              <tr>
                {block.columns.map((column) => (
                  <th
                    key={column}
                    scope="col"
                    className="sticky top-0 z-10 border-b border-line bg-surface px-3 py-2 text-left text-xs font-medium whitespace-nowrap text-fg-muted"
                  >
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, r) => (
                <tr key={r} className="transition-colors duration-(--duration-fast) hover:bg-hover">
                  {row.map((cell, c) => (
                    <td
                      key={c}
                      className={
                        c === 0
                          ? 'border-b border-line px-3 py-1.5 font-medium whitespace-nowrap text-fg [tr:last-child_&]:border-b-0'
                          : 'border-b border-line px-3 py-1.5 whitespace-nowrap text-fg-secondary tabular [tr:last-child_&]:border-b-0'
                      }
                    >
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </BlockCard>
      {block.caption ? (
        <figcaption className="px-1 text-xs text-fg-muted">{block.caption}</figcaption>
      ) : null}
    </figure>
  );
}
