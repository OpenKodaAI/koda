import { afterEach, expect, it } from 'vitest';
import { MirroredUsageRowSchema } from '@koda/contracts/link/usage';
import { createOutgoingUsage } from './outgoing';
import { usageEvent, usageHarness, type UsageHarness } from './testing';

/** What a host hands to its desktop (L21 §5.12). */

const RUN = 'run_01JT0000000000000000000RA1';
let h: UsageHarness;
afterEach(() => h.close());

const record = (idempotencyKey: string, runId: string | undefined = RUN) =>
  h.ledger.record(usageEvent({ idempotencyKey, attribution: runId ? { runId } : {} }))
    .usageEventId as string;
const names = (rows: readonly Record<string, unknown>[]) => rows.map(({ id }) => id);

it('gives each row once, in its order, in the form of the contract', () => {
  h = usageHarness();
  const out = createOutgoingUsage(h.db);
  expect(out.after(undefined, 10)).toEqual({ rows: [], cursor: null });
  const step = record(`${RUN}:stp_1:0:m:0`);
  // A summary, and a call of this computer that belongs to no run.
  const summary = record('compaction:01J:0:1:m:0');
  h.ledger.record(usageEvent({ idempotencyKey: 'title:1', attribution: {} }));

  const first = out.after(undefined, 1);
  expect(names(first.rows)).toEqual([step]);
  const second = out.after(first.cursor ?? undefined, 10);
  expect(names(second.rows)).toEqual([summary]);
  expect(second.rows[0]?.['idempotencyKey']).toBe(`${RUN}:compaction:01J:0:1:m:0`);
  expect(out.after(second.cursor ?? undefined, 10)).toEqual({ rows: [], cursor: second.cursor });
  for (const row of [...first.rows, ...second.rows])
    expect(MirroredUsageRowSchema.safeParse(row).error).toBeUndefined();
  expect(out.head()).toBe(3);
});

it('finds its place by the id, and starts again without it', () => {
  h = usageHarness();
  const out = createOutgoingUsage(h.db);
  const ids = [1, 2, 3].map((n) => record(`${RUN}:stp_${n}:0:m:0`));
  expect(names(out.after(`3.${ids[0]}`, 10).rows)).toEqual(ids.slice(1));
  expect(names(out.after('2.use_gone', 10).rows)).toEqual(ids);
  expect(names(out.after('nonsense', 10).rows)).toEqual(ids);
});
