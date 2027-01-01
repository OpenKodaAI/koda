import { createHash } from 'node:crypto';
import type { WriteTx } from '../../db';
import type { AutomationRow, KnownDelivery } from '../automations';
import type { HandledEvent } from '../intake';
import type { Note } from './notes';
import type { HostWorkDeps } from './ports';
import { HANDLED_DAYS, HANDLED_MAX, type AutomationIntakeV1, type HandledEntry } from './schemas';

/** What was handled for an automation moves with it, in both directions (L18 §5.13.3). */

const DAY = 24 * 3_600_000;
/** Two clocks are never equal. Later than this is no time that a host can have seen. */
export const SKEW = 15 * 60_000;

/** A long value travels as its digest, which JSON can never look like. */
const LONG = /^sha256:([0-9a-f]{64})$/;
export const valueText = (value: unknown): string => {
  const json = JSON.stringify(value) ?? 'null';
  return json.length <= 1_024 ? json : `sha256:${createHash('sha256').update(json).digest('hex')}`;
};
const digestOf = (toValue: string | null): string =>
  LONG.exec(toValue ?? '')?.[1] ??
  createHash('sha256')
    .update(toValue ?? 'null')
    .digest('hex');

export function seedOf(
  { automations, intake, clock }: Pick<HostWorkDeps, 'automations' | 'intake' | 'clock'>,
  row: AutomationRow,
): AutomationIntakeV1 {
  const watched =
    row.trigger_kind === 'event' ? intake.seed(row.id, HANDLED_MAX) : { handled: [], cursors: [] };
  const deliveries = row.trigger_kind === 'webhook' ? automations.deliveries(row.id) : [];
  return {
    automationId: row.id as AutomationIntakeV1['automationId'],
    lastScheduledAt: row.last_scheduled_at,
    handled: newest([
      ...(watched.handled as HandledEntry[]),
      ...deliveries.map((delivery) => ({ form: 'delivery' as const, ...delivery })),
    ]),
    cursors: watched.cursors.map((at) => ({
      ...at,
      accountId: at.accountId as `acc_${string}`,
      // Rows of items stay here: the shape has no place for their fields.
      vendorVersions: {},
    })),
    firedThrough: clock.now(),
  };
}

/** Times of the host on this clock. What is too old, or cannot have happened, is left out. */
export function readIntake(
  intake: AutomationIntakeV1 | undefined,
  { now, clockAhead, fallback }: { now: number; clockAhead: number; fallback: number | null },
) {
  const here = (at: number) => at - clockAhead;
  const handled: HandledEvent[] = [];
  const deliveries: KnownDelivery[] = [];
  for (const entry of intake?.handled ?? []) {
    const at = here(entry.at);
    if (at > now + SKEW || at < now - HANDLED_DAYS * DAY) continue;
    if (entry.form === 'delivery')
      deliveries.push({ deliveryId: entry.deliveryId, outcome: entry.outcome, at });
    else if (entry.form === 'key') handled.push({ ...entry, at });
    else {
      const { toValue, ...rest } = entry;
      handled.push({ ...rest, digest: digestOf(toValue), at });
    }
  }
  const said = intake?.firedThrough ?? null;
  const through = said === null ? fallback : here(said);
  return {
    handled,
    deliveries,
    cursors: intake?.cursors ?? [],
    lastScheduledAt: occurrence(intake?.lastScheduledAt ?? null, now),
    through: through === null ? null : Math.min(now, through),
  };
}

/** What fits into one message of the link next to everything else. The newest is worth the most. */
export const INTAKE_BYTES = 1_500_000;
export function newest<T extends { at: number }>(entries: readonly T[], bytes = INTAKE_BYTES): T[] {
  let left = bytes;
  return [...entries]
    .sort((a, b) => b.at - a.at)
    .slice(0, HANDLED_MAX)
    .filter((entry) => {
      left -= Buffer.byteLength(JSON.stringify(entry)) + 1;
      return left >= 0;
    });
}

/** An occurrence is an instant of the schedule and the same on every clock. */
export const occurrence = (at: number | null, now: number): number | null =>
  at !== null && at <= now + SKEW ? at : null;

export function adopt(
  deps: Pick<HostWorkDeps, 'automations' | 'intake'>,
  tx: WriteTx,
  row: Pick<AutomationRow, 'id' | 'trigger_kind'>,
  known: ReturnType<typeof readIntake>,
  { hostId, leftAt }: Note,
  backAt: number,
): void {
  // Before the token is answered here again: a repeat of what the host took starts nothing.
  if (row.trigger_kind === 'webhook') deps.automations.reserve(tx, row.id, known.deliveries);
  if (row.trigger_kind === 'event')
    deps.intake.adopt(tx, { automationId: row.id, hostId, ...known, leftAt, backAt });
}
