import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { readIntake, SKEW, valueText } from './intake';
import {
  AutomationIntakeV1Schema,
  HandledEntrySchema,
  HANDLED_MAX,
  HomeCallSchema,
  type AutomationIntakeV1,
} from './schemas';

/** What another computer says it did (L18 §5.13.3) is data: parsed, bounded and never of later. */

const DAY = 24 * 3_600_000;
const now = 100 * DAY;
const accountId = 'acc_01KDVDNA0047C4FEZDQK8YZGKW' as const;
const automationId = 'aut_01KDVDNA0047C4FEZDQK8YZGKW' as const;
const key = (dedupKey: string, at: number) =>
  ({ form: 'key', source: 'linear', accountId, dedupKey, at }) as const;
const intake = (patch: Partial<AutomationIntakeV1> = {}): AutomationIntakeV1 => ({
  automationId: automationId as AutomationIntakeV1['automationId'],
  lastScheduledAt: null,
  handled: [],
  cursors: [],
  firedThrough: null,
  ...patch,
});
const read = (value: AutomationIntakeV1 | undefined, clockAhead = 0, fallback = 7) =>
  readIntake(value, { now, clockAhead, fallback });

it('L18 §5.13.3: a time of later or of more than 30 days ago is left out', () => {
  const { handled } = read(
    intake({
      handled: [
        key('old', now - 30 * DAY - 1),
        key('kept', now - 30 * DAY),
        key('near', now + SKEW),
        key('later', now + SKEW + 1),
      ],
    }),
  );
  expect(handled).toMatchObject([{ dedupKey: 'kept' }, { dedupKey: 'near' }]);
});

it('L18 §5.13.3: times are moved to the clock of this computer', () => {
  const { handled, through, lastScheduledAt } = read(
    intake({ handled: [key('a', now)], firedThrough: now - 5, lastScheduledAt: now - DAY }),
    60_000,
  );
  expect(handled).toMatchObject([{ at: now - 60_000 }]);
  expect(through).toBe(now - 5 - 60_000);
  // An hour of the schedule is the same instant on every clock.
  expect(lastScheduledAt).toBe(now - DAY);
});

it('L18 §5.13.3: a host cannot have stopped later than now, nor fired an hour to come', () => {
  const far = read(intake({ firedThrough: now + DAY, lastScheduledAt: now + DAY }));
  expect(far).toMatchObject({ through: now, lastScheduledAt: null });
  expect(read(undefined)).toMatchObject({ through: 7, handled: [], lastScheduledAt: null });
});

it('L18 AC 67: a delivery is kept apart from the keys of events', () => {
  const at = now - 1;
  const { handled, deliveries } = read(
    intake({ handled: [{ form: 'delivery', deliveryId: 'd1', outcome: 'accepted', at }] }),
  );
  expect(handled).toEqual([]);
  expect(deliveries).toEqual([{ deliveryId: 'd1', outcome: 'accepted', at }]);
});

it('L18 AC 63: a value matches by its digest, whether it travelled whole or not', () => {
  const digest = (value: unknown) =>
    createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const long = 'x'.repeat(2_000);
  expect(valueText('done')).toBe('"done"');
  expect(valueText(long)).toBe(`sha256:${digest(long)}`);
  const value = (toValue: string) =>
    ({
      form: 'value',
      source: 'x',
      accountId,
      itemId: 'i',
      field: 'status',
      toValue,
      at: now,
    }) as const;
  const { handled } = read(intake({ handled: [value(valueText('done')), value(valueText(long))] }));
  expect(handled).toMatchObject([{ digest: digest('done') }, { digest: digest(long) }]);
});

it('L18 §5.13.3: what is too long, too much or unknown is refused as a whole', () => {
  const entry = key('a', 1);
  const refused = (value: object) => AutomationIntakeV1Schema.safeParse(value).success;
  expect(refused(intake({ handled: [entry] }))).toBe(true);
  expect(refused(intake({ handled: Array.from({ length: HANDLED_MAX + 1 }, () => entry) }))).toBe(
    false,
  );
  expect(refused({ ...intake(), more: 1 })).toBe(false);
  expect(HandledEntrySchema.safeParse(key('a'.repeat(513), 1)).success).toBe(false);
  expect(HandledEntrySchema.safeParse(key('a', -1)).success).toBe(false);
});

it('L24b §5.19: a call names a tool that this computer decides, and nothing else', () => {
  const call = {
    hostId: 'hst_01KDVDNA0047C4FEZDQK8YZGKW',
    callId: 'c',
    rootRunId: 'run_01KDVDNA0047C4FEZDQK8YZGKW',
    runId: 'run_01KDVDNA0047C4FEZDQK8YZGKW',
    tool: 'task_comment',
    input: {},
  };
  expect(HomeCallSchema.safeParse(call).success).toBe(true);
  expect(HomeCallSchema.safeParse({ ...call, tool: 'shell' }).success).toBe(false);
  expect(HomeCallSchema.safeParse({ ...call, callId: 'c'.repeat(129) }).success).toBe(false);
});

it('R4344: without a word of the host nobody can say up to when it fired', () => {
  const nothing = (value: AutomationIntakeV1 | undefined, fallback: number | null) =>
    readIntake(value, { now, clockAhead: 0, fallback }).through;
  expect(nothing(undefined, null)).toBeNull();
  expect(nothing(undefined, 7)).toBe(7);
  expect(nothing(intake({ firedThrough: now + DAY }), null)).toBe(now);
});
