import type { CardRule, Args, Item } from './ports';
import { NAMES } from './names';
import { fields, line, valuesAt, whole } from './values';

const MAX_COLUMNS = 12;
const MAX_ROWS = 20;

function cell(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'boolean') return String(value);
  return line(typeof value === 'object' ? JSON.stringify(value) : value, 300) ?? '';
}

interface Table {
  columns: string[];
  rows: string[][];
  total?: number | undefined;
}

/** Rows as a database connector gives them, or records of which each name is a column. */
function table(data: unknown, list: readonly unknown[]): Table | null {
  const top = fields(data);
  if (Array.isArray(top?.['columns']) && Array.isArray(top['rows'])) {
    const columns = (top['columns'] as unknown[]).slice(0, MAX_COLUMNS).map(cell);
    const all = top['rows'] as unknown[];
    const rows = all.slice(0, MAX_ROWS).map((row) => {
      const values = Array.isArray(row) ? (row as unknown[]) : [];
      return columns.map((_, index) => cell(values[index]));
    });
    return { columns, rows, total: whole(top['rowCount']) ?? all.length };
  }
  const entries = list.flatMap((one) => {
    const record = fields(one);
    return record ? [fields(record['fields']) ?? record] : [];
  });
  const columns = [...new Set(entries.slice(0, MAX_ROWS).flatMap((one) => Object.keys(one)))].slice(
    0,
    MAX_COLUMNS,
  );
  return {
    columns,
    rows: entries.slice(0, MAX_ROWS).map((one) => columns.map((name) => cell(one[name]))),
    total: entries.length,
  };
}

export function rowsItem(
  rule: CardRule,
  data: unknown,
  list: readonly unknown[],
  args: Args,
): Item | null {
  const found = table(data, list);
  if (!found || found.rows.length === 0) return null;
  const names = found.columns.map((name, index) => name || String(index + 1));
  if (names.length === 0) return null;
  const title = [...(rule.args?.title ?? []), ...NAMES.title]
    .flatMap((path) => valuesAt(args, path))
    .map((value) => line(value))
    .find((value) => value !== undefined);
  const place = (rule.args?.place ?? [])
    .flatMap((path) => valuesAt(args, path))
    .map((value) => line(value))
    .find((value) => value !== undefined);
  if (!title) return null;
  return {
    kind: 'rows',
    title,
    ...(place ? { place } : {}),
    rows: {
      columns: names.map((name) => line(name) ?? '–'),
      rows: found.rows,
      ...(found.total !== undefined ? { total: found.total } : {}),
    },
  };
}
