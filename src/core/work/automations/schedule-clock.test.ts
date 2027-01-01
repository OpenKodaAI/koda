import { expect, it, onTestFinished } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { automationHarness, HOUR, MINUTE, OWNER } from './testing';

/** Schedules whose zone, clock or stored text is not what it was (L18 §5.1, §5.3, §6). */

const DAY = 24 * HOUR;

function harness(at: string) {
  const h = automationHarness(migratedTestDb());
  h.clock.set(Date.parse(at));
  onTestFinished(async () => {
    await h.down();
    h.close();
  });
  return h;
}
const iso = (at: number | null) => new Date(at ?? 0).toISOString();

it('L18 §5.1: after the zone moves west, the same local time of the same day fires again', async () => {
  const h = harness('2026-03-02T10:00:00Z');
  const id = await h.schedule(h.addAgent(), '0 12 * * *', { on: { tz: 'UTC' } });
  await h.pass(2 * HOUR + MINUTE);
  expect(h.runs(id)).toMatchObject([{ status: 'running', local_occurrence: '2026-03-02T12:00' }]);
  await h.end();
  await h.pass(HOUR);
  // 13:01 UTC: twelve o'clock in New York is still to come.
  const trigger = { kind: 'schedule', cron: '0 12 * * *', tz: 'America/New_York' };
  await h.service.update({ id, patch: { trigger } } as never, OWNER);
  await h.flush();
  expect(iso(h.row(id).next_run_at)).toBe('2026-03-02T17:00:00.000Z');
  await h.pass(4 * HOUR + MINUTE);
  expect(h.runs(id).map((run) => iso(run.scheduled_at))).toEqual([
    '2026-03-02T12:00:00.000Z',
    '2026-03-02T17:00:00.000Z',
  ]);
});

it('L18 §5.3: a clock that was a month ahead for five minutes silences no schedule', async () => {
  const h = harness('2026-03-02T00:30:00Z');
  const id = await h.schedule(h.addAgent(), '0 * * * *', { on: { missed: 'skip' } });
  h.jump(30 * DAY);
  await h.pass(5 * MINUTE);
  h.jump(-30 * DAY);
  await h.pass(5 * MINUTE);
  const before = h.runs(id).length;
  await h.pass(3 * HOUR);
  expect(h.runs(id)).toHaveLength(before + 3);
  expect(h.row(id).next_run_at).toBeLessThanOrEqual(h.now() + HOUR);
});

it('L18 §5.3: a start with a clock years behind repeats and reports nothing once it is right', async () => {
  const h = harness('2026-03-02T00:30:00Z');
  const id = await h.schedule(h.addAgent(), '0 * * * *');
  for (let hour = 0; hour < 3; hour += 1) {
    await h.pass(HOUR);
    await h.end();
  }
  const before = h.runs(id);
  expect(before).toHaveLength(3);
  await h.down();
  h.jump(-6 * 365 * DAY);
  await h.up();
  await h.pass(3 * MINUTE);
  h.jump(6 * 365 * DAY);
  await h.pass(3 * MINUTE);
  expect(h.runs(id)).toEqual(before);
  await h.pass(HOUR);
  expect(h.runs(id)).toHaveLength(4);
});

for (const missed of ['skip', 'run-once', 'catch-up'] as const)
  it(`R4738 (${missed}): a session with a clock years behind leaves nothing to the next start`, async () => {
    const h = harness('2026-03-02T00:30:00Z');
    const id = await h.schedule(h.addAgent(), '0 * * * *', { on: { missed } });
    await h.pass(HOUR);
    await h.end();
    const before = h.runs(id);
    expect(before).toHaveLength(1);
    await h.down();
    h.jump(-6 * 365 * DAY);
    await h.up();
    await h.pass(3 * MINUTE);
    // It starts twice before the clock is right.
    await h.restart();
    await h.pass(3 * MINUTE);
    await h.down();
    h.jump(6 * 365 * DAY);
    await h.up();
    await h.pass(MINUTE);
    expect(h.runs(id)).toEqual(before);
    // An hour that was slept through afterwards is missed as always.
    await h.down();
    h.jump(HOUR);
    await h.up();
    expect(h.runs(id)).toHaveLength(2);
  });

it('R4738: what is made while the clock is behind owes nothing from before it either', async () => {
  const h = harness('2026-03-02T00:30:00Z');
  const agent = h.addAgent();
  await h.schedule(agent, '0 * * * *', { on: { missed: 'skip' } });
  await h.down();
  h.jump(-6 * 365 * DAY);
  await h.up();
  const id = await h.schedule(agent, '0 * * * *', { on: { missed: 'catch-up' } });
  await h.down();
  h.jump(6 * 365 * DAY);
  await h.up();
  await h.pass(MINUTE);
  expect(h.runs(id)).toEqual([]);
});

it('R4738: a schedule made and turned on again with a clock behind goes back to its making only', async () => {
  const h = harness('2026-03-02T00:30:00Z');
  const id = await h.schedule(h.addAgent(), '0 * * * *', { on: { missed: 'catch-up' } });
  h.service.setEnabled({ id, enabled: false } as never, OWNER);
  await h.down();
  h.jump(-6 * 365 * DAY);
  await h.up();
  h.service.setEnabled({ id, enabled: true } as never, OWNER);
  await h.down();
  h.jump(6 * 365 * DAY);
  await h.up();
  await h.pass(MINUTE);
  expect(h.runs(id)).toEqual([]);
});

it('R4738: the mark of a clock that was ahead hides nothing that is missed weeks later', async () => {
  const h = harness('2026-03-02T00:30:00Z');
  const id = await h.schedule(h.addAgent(), '0 0 * * *', { on: { missed: 'skip' } });
  h.jump(10 * DAY);
  await h.pass(5 * MINUTE);
  h.jump(-10 * DAY);
  for (let day = 0; day < 3; day += 1) await h.pass(DAY);
  await h.end();
  await h.down();
  h.jump(9 * DAY);
  const before = h.runs(id).length;
  await h.up();
  expect(h.runs(id).slice(before)).toMatchObject([{ skip_reason: 'missed', missed_count: 7 }]);
});

it('L18 §6: a schedule that cannot be read is turned off and hides no other', async () => {
  const h = harness('2026-03-02T00:00:00Z');
  const agent = h.addAgent();
  const broken = await h.schedule(agent, '1 * * * *');
  const fine = await h.schedule(agent, '1 * * * *');
  h.db.conn.prepare("update automations set tz = 'No/Where' where id = ?").run(broken);
  const upcoming = () => h.service.upcoming({ count: 3 });
  // Before anything was due, and after.
  expect(upcoming()).toHaveLength(3);
  expect(h.service.get({ id: broken as `aut_${string}` })).toMatchObject({
    schedule: { next: [] },
  });
  h.clock.advance(MINUTE);
  await h.flush();
  expect(h.row(broken)).toMatchObject({ enabled: 0, paused_reason: 'user', next_run_at: null });
  expect(
    h.sink.records.filter(({ msg }) => msg === 'automation schedule could not be read'),
  ).toHaveLength(1);
  expect(h.runs(fine)).toMatchObject([{ status: 'running' }]);
  expect(upcoming()).toHaveLength(3);
  // Turning it on without a repair says what is wrong.
  expect(() => h.service.setEnabled({ id: broken, enabled: true } as never, OWNER)).toThrow(
    expect.objectContaining({ code: 'automation.invalid_tz' }) as Error,
  );
  const trigger = { kind: 'schedule', cron: '5 * * * *', tz: 'UTC' };
  await h.service.update({ id: broken, patch: { trigger } } as never, OWNER);
  h.service.setEnabled({ id: broken, enabled: true } as never, OWNER);
  await h.pass(5 * MINUTE);
  expect(h.runs(broken)).toHaveLength(1);
});
