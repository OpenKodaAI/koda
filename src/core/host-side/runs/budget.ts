import * as z from 'zod';
import type { Db, WriteTx } from '../../db';
import type { GivenCaps } from '../../guardrails';
import { linkRun } from './rows';

/**
 * The amounts that came with a run (L24b §5.17). They are read from its bundle, so they hold after
 * a restart too. A new amount for the period replaces the one of the bundle in its row; the digest
 * beside it still names what the desktop sent at the start.
 */
const Caps = z.object({
  runCapMicroUsd: z.int().nullable(),
  runCapTokens: z.int().nullable(),
  periodCapMicroUsd: z.int().nullable(),
  basis: z.enum(['billable', 'equivalent']),
});

export function createGivenCaps(db: Db) {
  const stored = db.conn
    .prepare(
      `select json_extract(bundle_json, '$.budget') from link_runs
        where run_id = ? and bundle_json is not null`,
    )
    .pluck();
  const of = (rootRunId: string): GivenCaps | undefined => {
    const text = stored.get(rootRunId);
    return typeof text === 'string' ? Caps.parse(JSON.parse(text)) : undefined;
  };
  return {
    of,
    /** True when the run may spend more than before, or nothing limits it any more. */
    replace(tx: WriteTx, rootRunId: string, periodCapMicroUsd: number | null): boolean {
      const before = linkRun(tx, rootRunId) && of(rootRunId);
      // Every new link says it again. What is stored stays as it came until it changes.
      if (!before || before.periodCapMicroUsd === periodCapMicroUsd) return false;
      tx.conn
        .prepare(
          `update link_runs
              set bundle_json = json_set(bundle_json, '$.budget.periodCapMicroUsd', ?)
            where run_id = ?`,
        )
        .run(periodCapMicroUsd, rootRunId);
      const { periodCapMicroUsd: old } = before;
      return old !== null && (periodCapMicroUsd === null || periodCapMicroUsd > old);
    },
  };
}
export type GivenBudget = ReturnType<typeof createGivenCaps>;
