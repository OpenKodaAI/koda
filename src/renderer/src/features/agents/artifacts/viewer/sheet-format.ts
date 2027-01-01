import type { ArtifactSheet } from '@/domain';

/** A cell as shown: numbers in the column's format, in the user's locale. */
export function formatCell(
  value: string | number | null | undefined,
  format: NonNullable<ArtifactSheet['formats']>[number] | undefined,
  locale = 'en',
): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  switch (format) {
    case 'currency':
      return new Intl.NumberFormat(locale, {
        style: 'currency',
        currency: 'USD',
        maximumFractionDigits: 0,
      }).format(value);
    case 'percent':
      return new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 }).format(
        value,
      );
    case 'integer':
      return new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(value);
    default:
      return new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(value);
  }
}

/** Grid size to draw: the data plus empty cells so it reads as a sheet. */
export function sheetExtent(
  sheet: ArtifactSheet,
  minRows = 40,
  minCols = 12,
): { rows: number; cols: number } {
  const cols = Math.max(minCols, ...sheet.rows.map((row) => row.length));
  return { rows: Math.max(minRows, sheet.rows.length), cols };
}

/** Moves a selection by an arrow key, inside the extent. */
export function moveCell(
  cell: { row: number; col: number },
  key: string,
  extent: { rows: number; cols: number },
): { row: number; col: number } {
  const clamp = (value: number, max: number) => Math.max(0, Math.min(max - 1, value));
  switch (key) {
    case 'ArrowUp':
      return { ...cell, row: clamp(cell.row - 1, extent.rows) };
    case 'ArrowDown':
    case 'Enter':
      return { ...cell, row: clamp(cell.row + 1, extent.rows) };
    case 'ArrowLeft':
      return { ...cell, col: clamp(cell.col - 1, extent.cols) };
    case 'ArrowRight':
    case 'Tab':
      return { ...cell, col: clamp(cell.col + 1, extent.cols) };
    default:
      return cell;
  }
}
