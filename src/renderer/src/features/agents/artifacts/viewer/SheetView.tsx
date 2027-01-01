import { useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { ArtifactSheet } from '@/domain';
import { cn } from '@/shared/lib/cn';
import { columnName } from '../../lib/artifacts';
import { formatCell, moveCell, sheetExtent } from './sheet-format';

export interface SheetViewProps {
  sheets: ArtifactSheet[];
}

/**
 * A spreadsheet: name box and value bar, column letters and row numbers that stay put, the
 * header row frozen, numbers formatted per column, a selected cell, and sheet tabs.
 */
export function SheetView({ sheets }: SheetViewProps) {
  const { t, i18n } = useTranslation('agents');
  const [index, setIndex] = useState(0);
  const [cell, setCell] = useState({ row: 1, col: 1 });
  const sheet = sheets[index] ?? sheets[0]!;
  const extent = sheetExtent(sheet);
  const raw = sheet.rows[cell.row]?.[cell.col];
  const shown = (row: number, col: number) =>
    formatCell(sheet.rows[row]?.[col], row === 0 ? undefined : sheet.formats?.[col], i18n.language);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = moveCell(cell, event.key, extent);
    if (next === cell) return;
    event.preventDefault();
    event.stopPropagation();
    setCell(next);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-surface">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-line px-2 text-xs">
        <span className="flex h-6 w-16 items-center justify-center rounded-sm border border-line font-mono text-fg-secondary">
          {columnName(cell.col)}
          {cell.row + 1}
        </span>
        <span className="font-mono text-fg-faint italic" aria-hidden>
          fx
        </span>
        <span className="min-w-0 flex-1 truncate font-mono text-fg tabular" aria-live="polite">
          {raw === null || raw === undefined ? '' : String(raw)}
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        <table
          role="grid"
          tabIndex={0}
          data-own-keys
          onKeyDown={onKeyDown}
          aria-label={t('viewer.sheetGrid', { name: sheet.name })}
          className="border-separate border-spacing-0 text-xs outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
        >
          <thead>
            <tr>
              <th className="sticky top-0 left-0 z-30 h-6 w-11 min-w-11 border-r border-b border-line bg-inset" />
              {Array.from({ length: extent.cols }, (_, col) => (
                <th
                  key={col}
                  scope="col"
                  className={cn(
                    'sticky top-0 z-20 h-6 border-r border-b border-line bg-inset font-normal text-fg-muted',
                    col === cell.col && 'bg-selected text-fg',
                  )}
                  style={{ minWidth: col === 0 ? 176 : 104 }}
                >
                  {columnName(col)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: extent.rows }, (_, row) => (
              <tr key={row}>
                <th
                  scope="row"
                  className={cn(
                    'sticky left-0 z-10 h-7 border-r border-b border-line bg-inset px-1 text-center font-normal text-fg-muted tabular',
                    row === 0 && 'top-6 z-20',
                    row === cell.row && 'bg-selected text-fg',
                  )}
                >
                  {row + 1}
                </th>
                {Array.from({ length: extent.cols }, (_, col) => {
                  const value = sheet.rows[row]?.[col];
                  const selected = row === cell.row && col === cell.col;
                  return (
                    <td
                      key={col}
                      role="gridcell"
                      aria-selected={selected}
                      onClick={() => setCell({ row, col })}
                      className={cn(
                        'h-7 max-w-64 truncate border-r border-b border-line px-2',
                        row === 0 && 'sticky top-6 z-10 bg-success-soft font-medium text-fg',
                        row !== 0 && 'bg-surface text-fg-secondary',
                        typeof value === 'number' && 'text-right tabular',
                        selected && 'outline-2 -outline-offset-2 outline-success',
                      )}
                    >
                      {shown(row, col)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div
        role="tablist"
        aria-label={t('viewer.sheets')}
        className="flex h-9 shrink-0 items-center gap-1 border-t border-line bg-inset px-2"
      >
        {sheets.map((item, i) => (
          <button
            key={item.name}
            type="button"
            role="tab"
            aria-selected={i === index}
            onClick={() => {
              setIndex(i);
              setCell({ row: 1, col: 1 });
            }}
            className={cn(
              'h-7 rounded-sm px-3 text-xs outline-none focus-visible:outline-2 focus-visible:outline-ring',
              i === index
                ? 'bg-surface font-medium text-fg shadow-sm'
                : 'text-fg-muted hover:bg-hover hover:text-fg',
            )}
          >
            {item.name}
          </button>
        ))}
      </div>
    </div>
  );
}
