import type { Db } from '../../src/core/db';

export interface Observed {
  statements: { sql: string; ms: number }[];
  /** Ordinary write transactions. The durable ones have a budget of their own. */
  writes: number[];
}

/** Collects what the Core thread does with the database while `work` runs. */
export async function observed(db: Db, work: () => unknown): Promise<Observed> {
  const seen: Observed = { statements: [], writes: [] };
  db.observe({
    elapsed: () => performance.now(),
    statement: (sql, ms) => void seen.statements.push({ sql, ms }),
    transaction: (ms, durable) => {
      if (!durable) seen.writes.push(ms);
    },
  });
  try {
    await work();
  } finally {
    db.observe(undefined);
  }
  return seen;
}

/** Statements and rows written of one call: whole numbers that are the same on every machine. */
export async function counted(db: Db, work: () => unknown) {
  const changes = db.conn.prepare('select total_changes()').pluck();
  const before = changes.get() as number;
  const { statements } = await observed(db, work);
  return { statements: statements.length, rows: (changes.get() as number) - before };
}
