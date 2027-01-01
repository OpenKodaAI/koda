import { useTranslation } from 'react-i18next';
import type { ArtifactSheet } from '@/domain';
import { cn } from '@/shared/lib/cn';
import { columnName } from '../../lib/artifacts';
import { formatCell } from '../viewer/sheet-format';

export interface SheetThumbProps {
  sheet: ArtifactSheet | undefined;
}

const MIN_ROWS = 14;
const MIN_COLS = 6;

/** The top-left corner of the first sheet: letters, row numbers, the header row and values. */
export function SheetThumb({ sheet }: SheetThumbProps) {
  const { i18n } = useTranslation();
  const rows = sheet?.rows ?? [];
  const cols = Math.max(MIN_COLS, ...rows.map((row) => row.length));
  return (
    <div
      data-theme="light"
      className="absolute overflow-hidden rounded-tl-lg bg-raised text-sm shadow-md"
      style={{ left: 44, top: 40, width: 512, height: 384 }}
    >
      <div className="flex h-7 border-b border-line bg-inset text-xs text-fg-muted">
        <span className="w-10 shrink-0 border-r border-line" />
        {Array.from({ length: cols }, (_, col) => (
          <span
            key={col}
            className="flex shrink-0 items-center justify-center border-r border-line"
            style={{ width: col === 0 ? 140 : 96 }}
          >
            {columnName(col)}
          </span>
        ))}
      </div>
      {Array.from({ length: Math.max(MIN_ROWS, rows.length) }, (_, row) => (
        <div key={row} className="flex h-8 border-b border-line">
          <span className="flex w-10 shrink-0 items-center justify-center border-r border-line bg-inset text-xs text-fg-muted tabular">
            {row + 1}
          </span>
          {Array.from({ length: cols }, (_, col) => {
            const value = rows[row]?.[col];
            return (
              <span
                key={col}
                className={cn(
                  'flex shrink-0 items-center truncate border-r border-line px-2.5',
                  row === 0 ? 'bg-success-soft font-medium text-fg' : 'text-fg-secondary',
                  typeof value === 'number' && 'justify-end tabular',
                )}
                style={{ width: col === 0 ? 140 : 96 }}
              >
                {formatCell(value, row === 0 ? undefined : sheet?.formats?.[col], i18n.language)}
              </span>
            );
          })}
        </div>
      ))}
    </div>
  );
}
