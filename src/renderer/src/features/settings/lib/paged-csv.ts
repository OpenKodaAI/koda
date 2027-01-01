import { csvLine } from '@/shared/lib/csv';

interface Page<Row> {
  items: readonly Row[];
  nextCursor?: string | null | undefined;
}

/** More pages than this is no table for a person. */
const PAGES = 200;

/** Every row the Core still has, from the first page on, as a table with one line per row. */
export async function pagedCsv<Row>(
  columns: Record<string, (row: Row) => string>,
  read: (cursor: string | undefined) => Promise<Page<Row>>,
): Promise<{ text: string; rows: number; truncated: boolean }> {
  const lines = [csvLine(Object.keys(columns))];
  let cursor: string | undefined;
  for (let page = 0; page < PAGES; page += 1) {
    const { items, nextCursor } = await read(cursor);
    for (const row of items)
      lines.push(csvLine(Object.values(columns).map((column) => column(row))));
    cursor = nextCursor ?? undefined;
    if (cursor === undefined) break;
  }
  return { text: lines.join(''), rows: lines.length - 1, truncated: cursor !== undefined };
}
