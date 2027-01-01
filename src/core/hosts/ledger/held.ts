import * as z from 'zod';

/**
 * The amounts that a host may hold (L24b §5.33.7). `since` says from when the first ones count, and
 * `next` is what every day and month after that gives. All times are of this desktop.
 */
const Amounts = z.object({
  agentDay: z.record(z.string(), z.int()),
  workspaceMonth: z.int(),
});
export const HeldEnvelopeSchema = Amounts.extend({
  since: z.object({ agentDay: z.int(), workspaceMonth: z.int() }),
  next: Amounts,
});
export type HeldEnvelope = z.infer<typeof HeldEnvelopeSchema>;
export type AmountOf = { agentId: string } | 'month';

/** What the host counts up to in the period that began at `from`. Undefined: nothing limits it. */
export function heldIn(held: HeldEnvelope, of: AmountOf, from: number): number | undefined {
  const { since, next } = held;
  if (of === 'month')
    return (from > since.workspaceMonth ? next : held).workspaceMonth || undefined;
  return (from > since.agentDay ? next : held).agentDay[of.agentId];
}

/** A message went out and nobody said that it came. The host has one of the two. */
export function either(before: HeldEnvelope | undefined, now: HeldEnvelope): HeldEnvelope {
  if (!before) return now;
  const { since } = now;
  const days = (one: Record<string, number>, two: (agentId: string) => number | undefined) =>
    Object.fromEntries(
      [...new Set([...Object.keys(one), ...Object.keys(before.next.agentDay)])].map((id) => [
        id,
        Math.max(one[id] ?? 0, two(id) ?? 0),
      ]),
    );
  return {
    agentDay: days(now.agentDay, (agentId) => heldIn(before, { agentId }, since.agentDay)),
    workspaceMonth: Math.max(
      now.workspaceMonth,
      heldIn(before, 'month', since.workspaceMonth) ?? 0,
    ),
    since,
    next: {
      agentDay: days(now.next.agentDay, (id) => before.next.agentDay[id]),
      workspaceMonth: Math.max(now.next.workspaceMonth, before.next.workspaceMonth),
    },
  };
}
