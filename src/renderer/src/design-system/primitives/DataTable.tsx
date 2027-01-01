import { ArrowDown, ArrowUp, ChevronsUpDown } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { cn } from '@/shared/lib/cn';

export interface DataTableColumn<T> {
  id: string;
  header: ReactNode;
  cell: (row: T) => ReactNode;
  align?: 'left' | 'center' | 'right';
  /** Monospace, tabular figures (numbers, ids, hashes). */
  numeric?: boolean;
  /** CSS width, e.g. `120` or `'30%'`. */
  width?: number | string;
  /** Makes the header sortable by this value. */
  sortValue?: (row: T) => string | number;
  /** Extra classes for the body cells. */
  className?: string;
}

export type SortDirection = 'asc' | 'desc';

export interface DataTableSort {
  id: string;
  direction: SortDirection;
}

export interface DataTableProps<T> {
  columns: DataTableColumn<T>[];
  rows: T[];
  getRowId: (row: T) => string;
  onRowClick?: (row: T) => void;
  /** Highlights a row as selected. */
  selectedId?: string;
  defaultSort?: DataTableSort;
  /** Shown in a single full-width row when `rows` is empty. */
  empty?: ReactNode;
  /** Row height: `md` follows the density token, `sm` is 28px. */
  density?: 'sm' | 'md';
  className?: string;
}

const alignClass = { left: 'text-left', center: 'text-center', right: 'text-right' } as const;

/** Sorts rows by a column; stable, strings compared with locale-aware numeric collation. */
export function sortRows<T>(
  rows: T[],
  column: DataTableColumn<T> | undefined,
  direction: SortDirection,
): T[] {
  const get = column?.sortValue;
  if (!get) return rows;
  const factor = direction === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = get(a);
    const y = get(b);
    const order =
      typeof x === 'number' && typeof y === 'number'
        ? x - y
        : String(x).localeCompare(String(y), undefined, { numeric: true, sensitivity: 'base' });
    return order * factor;
  });
}

/** Typed table with sticky header, optional local sorting and clickable rows. */
export function DataTable<T>({
  columns,
  rows,
  getRowId,
  onRowClick,
  selectedId,
  defaultSort,
  empty,
  density = 'md',
  className,
}: DataTableProps<T>) {
  const [sort, setSort] = useState<DataTableSort | undefined>(defaultSort);

  const sorted = useMemo(
    () =>
      sort
        ? sortRows(
            rows,
            columns.find((column) => column.id === sort.id),
            sort.direction,
          )
        : rows,
    [rows, columns, sort],
  );

  const toggleSort = (id: string) => {
    setSort((current) => {
      if (current?.id !== id) return { id, direction: 'asc' };
      if (current.direction === 'asc') return { id, direction: 'desc' };
      return undefined;
    });
  };

  const rowHeight = density === 'sm' ? 'h-7' : 'h-row';

  return (
    <div className={cn('relative w-full overflow-auto', className)}>
      <table className="w-full border-separate border-spacing-0 text-sm">
        <thead>
          <tr>
            {columns.map((column) => {
              const active = sort?.id === column.id ? sort.direction : undefined;
              const align = column.align ?? (column.numeric ? 'right' : 'left');
              return (
                <th
                  key={column.id}
                  scope="col"
                  aria-sort={
                    active === 'asc' ? 'ascending' : active === 'desc' ? 'descending' : undefined
                  }
                  style={{ width: column.width }}
                  className={cn(
                    'sticky top-0 z-10 h-8 border-b border-line bg-surface px-3 text-xs font-medium whitespace-nowrap text-fg-muted',
                    alignClass[align],
                  )}
                >
                  {column.sortValue ? (
                    <button
                      type="button"
                      onClick={() => toggleSort(column.id)}
                      className={cn(
                        'group -mx-1 inline-flex items-center gap-1 rounded-xs px-1 transition-colors duration-(--duration-fast) hover:text-fg',
                        align === 'right' && 'flex-row-reverse',
                        active && 'text-fg',
                      )}
                    >
                      {column.header}
                      {active === 'asc' ? (
                        <ArrowUp strokeWidth={1.75} className="size-3" />
                      ) : active === 'desc' ? (
                        <ArrowDown strokeWidth={1.75} className="size-3" />
                      ) : (
                        <ChevronsUpDown
                          strokeWidth={1.75}
                          className="size-3 opacity-0 transition-opacity group-hover:opacity-100"
                        />
                      )}
                    </button>
                  ) : (
                    column.header
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {sorted.length === 0 && empty ? (
            <tr>
              <td colSpan={columns.length} className="px-3 py-8 text-center text-sm text-fg-muted">
                {empty}
              </td>
            </tr>
          ) : null}
          {sorted.map((row) => {
            const id = getRowId(row);
            return (
              <tr
                key={id}
                data-selected={selectedId === id || undefined}
                tabIndex={onRowClick ? 0 : undefined}
                onClick={onRowClick ? () => onRowClick(row) : undefined}
                onKeyDown={
                  onRowClick
                    ? (event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault();
                          onRowClick(row);
                        }
                      }
                    : undefined
                }
                className={cn(
                  'group/row transition-colors duration-(--duration-fast)',
                  'hover:bg-hover data-[selected]:bg-selected',
                  onRowClick && 'focus-visible:bg-hover focus-visible:outline-offset-[-2px]',
                )}
              >
                {columns.map((column) => (
                  <td
                    key={column.id}
                    className={cn(
                      rowHeight,
                      'border-b border-line px-3 text-fg group-last/row:border-b-0',
                      alignClass[column.align ?? (column.numeric ? 'right' : 'left')],
                      column.numeric && 'font-mono text-xs tabular',
                      column.className,
                    )}
                  >
                    {column.cell(row)}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
