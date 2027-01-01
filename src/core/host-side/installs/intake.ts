import type { AutomationIntakeV1 } from '@koda/contracts/link/automations';
import type { WriteTx } from '../../db';
import { eventTriggerOf, type AutomationRow } from '../../work/automations';
import { newest, readIntake, valueText } from '../../work/hosts';
import type { InstallTargets } from './ports';

/** What this host has handled for an install, and what its desktop had handled before (L18 §5.13.3). */

type Entry = AutomationIntakeV1['handled'][number];
type Targets = Pick<InstallTargets, 'handOver' | 'intake'>;
/** More than any message takes. `newest` cuts it to the size of one. */
const LOOKED_AT = 50_000;

/** In the transaction that stops it: nothing is fired after this. */
export function takenBy(
  { handOver, intake }: Targets,
  row: AutomationRow,
  now: number,
): AutomationIntakeV1 {
  const trigger = row.trigger_kind === 'event' ? eventTriggerOf(row) : undefined;
  const { handled, cursors } = trigger
    ? intake.taken(trigger, LOOKED_AT)
    : { handled: [], cursors: [] };
  const deliveries = row.trigger_kind === 'webhook' ? handOver.deliveries(row.id) : [];
  const entries = [
    ...handled.map((entry) => {
      if (entry.form === 'key') return entry;
      const { value, ...rest } = entry;
      return { ...rest, toValue: valueText(value) };
    }),
    ...deliveries.map((delivery) => ({ form: 'delivery' as const, ...delivery })),
  ] as Entry[];
  return {
    automationId: row.id as AutomationIntakeV1['automationId'],
    lastScheduledAt: row.last_scheduled_at,
    handled: newest(entries),
    cursors: cursors.map((at) => ({
      ...at,
      accountId: at.accountId as AutomationIntakeV1['cursors'][number]['accountId'],
      vendorVersions: {},
    })),
    firedThrough: now,
  };
}

/** Nothing here is started for what the desktop took. `ahead`: how far its clock is before this one. */
export function seed(
  { handOver, intake }: Targets,
  tx: WriteTx,
  row: AutomationRow,
  given: AutomationIntakeV1,
  { now, ahead }: { now: number; ahead: number },
): void {
  const known = readIntake(given, { now, clockAhead: ahead, fallback: now });
  if (row.trigger_kind === 'webhook') handOver.reserve(tx, row.id, known.deliveries);
  if (row.trigger_kind === 'event')
    // No event of this host is older than its first install, so none is looked at again.
    intake.adopt(tx, { automationId: row.id, hostId: DESKTOP, ...known, leftAt: 0, backAt: 0 });
}
const DESKTOP = 'desktop';
