import Cursor from 'pg-cursor';
import * as z from 'zod';
import type { PgRequest, SqlCommand } from './ports';

/** The first batch is small, because one row can fill the result. Later ones double. */
const firstBatch = 8;
const largestBatch = 512;
/** Wire bytes one batch may keep in memory. Further rows of that batch are counted and dropped. */
const keptBytes = 32 * 1024 * 1024;

const metadata = z.object({
  fields: z.array(z.object({ name: z.string() })),
  rowCount: z.int().nonnegative().nullable(),
});
interface DataRow {
  length: number;
}
// pg-cursor calls this method for every row but does not declare it.
const RowCursor = Cursor as unknown as new (
  ...args: ConstructorParameters<typeof Cursor>
) => Cursor<unknown> & { handleDataRow(row: DataRow): void };

export class BoundedCursor extends RowCursor {
  private kept = 0;
  private dropped = 0;
  constructor({ text, values }: SqlCommand) {
    super(text, values, {
      rowMode: 'array',
      types: { getTypeParser: () => (value: string) => value },
    });
  }
  override handleDataRow(row: DataRow) {
    this.kept += row.length;
    if (this.kept > keptBytes) this.dropped++;
    else super.handleDataRow(row);
  }
  batch(size: number) {
    this.kept = this.dropped = 0;
    return new Promise<{ rows: unknown[]; dropped: number; result: unknown }>((resolve, reject) => {
      this.read(size, (error, rows, result) =>
        error ? reject(error) : resolve({ rows, result, dropped: this.dropped }),
      );
    });
  }
}
/**
 * A read stops once the sink cannot take more, so its total stays unknown (R4072). A write is read
 * to the end: its statement and its count must be complete.
 */
export async function drain<T>(cursor: BoundedCursor, req: PgRequest<T>) {
  let count: number | null = null;
  let complete = true;
  for (let size = firstBatch; ; size = Math.min(size * 2, largestBatch)) {
    const { rows, dropped, result } = await cursor.batch(size);
    req.guard();
    if (result !== undefined) {
      const { fields, rowCount } = metadata.parse(result);
      req.sink.add(
        fields.map((field) => field.name),
        rows,
      );
      if (dropped) req.sink.skip(dropped);
      count = rowCount;
    }
    if (rows.length + dropped < size) break;
    if (!req.command.write && req.sink.full()) {
      complete = false;
      break;
    }
  }
  await cursor.close();
  return req.sink.finish(complete ? count : null, complete);
}
