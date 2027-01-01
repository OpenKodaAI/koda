import * as z from 'zod';
import { createKernelMeta, type WriteTx } from '../../db';
import type { AutomationsCtx } from './context';
import type { AutomationRow } from './rows';

/**
 * The newest watermark that lay ahead of the clock (L18 §5.3, R4710, R4738). Either the clock was
 * ahead when it was written, or it is behind now, and only time tells. It outlives a restart: a
 * computer that starts years behind is often shut down before its clock is right.
 */

const DAY = 24 * 3_600_000;
export const CLOCK_MARK = 'automations.clockMark';

const Mark = z.object({
  at: z.number(),
  /** The clock when it was put aside. */
  since: z.number(),
  /** Koda worked on for more than a day before it: the clock was ahead when it was written. */
  doubtful: z.boolean(),
});
type Ctx = Pick<AutomationsCtx, 'db' | 'clock'>;

function read(ctx: Ctx) {
  return Mark.safeParse(createKernelMeta(ctx).get(CLOCK_MARK)).data;
}
const write = (ctx: Ctx, tx: WriteTx, mark: z.infer<typeof Mark> | null) =>
  createKernelMeta(ctx).set(tx, CLOCK_MARK, mark);

/** At a start. A doubtful mark would hide what was missed while the app was closed. */
export function dropDoubtful(ctx: Ctx): void {
  if (read(ctx)?.doubtful) ctx.db.write((tx) => write(ctx, tx, null));
}

/** After every schedule was scanned: none is behind the mark any more. */
export function dropPassed(ctx: Ctx): void {
  const mark = read(ctx);
  if (mark && mark.at <= ctx.clock.now()) ctx.db.write((tx) => write(ctx, tx, null));
}

/**
 * Where a schedule goes on from. A mark ahead of the clock would keep it silent until then, so it is
 * put aside. When the clock comes to it after all, the wrong time was the one in between, and
 * nothing up to the mark is due again.
 */
export function resume(
  ctx: Ctx,
  tx: WriteTx,
  automation: Pick<AutomationRow, 'last_scheduled_at'>,
  now: number,
): number {
  const last = automation.last_scheduled_at ?? now;
  const mark = read(ctx);
  if (last > now + DAY) {
    if (!mark || last > mark.at) write(ctx, tx, { at: last, since: now, doubtful: false });
    return now;
  }
  if (mark && !mark.doubtful && mark.at > now && now - mark.since > DAY)
    write(ctx, tx, { ...mark, doubtful: true });
  return mark && mark.at <= now ? Math.max(last, mark.at) : last;
}
