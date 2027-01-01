import { slice, type Clock } from '../kernel';
import type { Db, WriteTx } from './ports';
import { attempt } from './sqlite';

export interface SliceOptions<T> {
  /** Before each transaction. A throw ends the job, and what is written so far stays. */
  before?(): void;
  /**
   * What becomes of an item that threw, after the commit of the ones before it. The job goes on with
   * the next one, unless this throws. Without it the error ends the job.
   */
  failed?(item: T, error: unknown): void;
  /** Counts for the 500 rows that a transaction may have. */
  weight?(item: T): number;
}

const ROWS = 500;
/** Who follows the change feed or the events looks once for so many slices, and at the end. */
const SLICES_A_WAKE = 8;
const yieldToLoop = () => new Promise<void>((done) => setImmediate(done));

/**
 * Writes the items in their order, in as few transactions as fit (L27 §5.3, R5682): each goes on
 * until its slice of time is over or it has 500 rows, and then lets other work in. A cut lies between
 * two items, so an item writes with itself what says that it is done. An item that throws leaves
 * nothing behind.
 */
export async function writeInSlices<T>(
  { db, clock }: { db: Pick<Db, 'write'>; clock: Pick<Clock, 'monotonic'> },
  items: readonly T[],
  work: (tx: WriteTx, item: T) => void,
  { before, failed, weight = () => 1 }: SliceOptions<T> = {},
): Promise<void> {
  const wake = new Set<() => void>();
  const awake = () => {
    const due = [...wake];
    wake.clear();
    for (const run of due) run();
  };
  try {
    for (let at = 0, slices = 1; at < items.length; slices += 1) {
      if (at > 0) await yieldToLoop();
      before?.();
      let broken: { item: T; error: unknown } | undefined;
      db.write((tx) => {
        const over = slice(clock);
        for (let rows = 0; at < items.length && !broken;) {
          const item = items[at] as T;
          at += 1;
          rows += weight(item);
          try {
            attempt(tx, () => work(tx, item));
          } catch (error) {
            // It ended the transaction, and with it the items before.
            if (!tx.conn.inTransaction) throw error;
            broken = { item, error };
          }
          if (over() || rows >= ROWS) return;
        }
      }, wake);
      if (slices % SLICES_A_WAKE === 0) awake();
      if (!broken) continue;
      if (!failed) throw broken.error;
      failed(broken.item, broken.error);
    }
  } finally {
    awake();
  }
}
