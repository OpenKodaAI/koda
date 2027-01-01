import { expect, it, onTestFinished, vi } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { automationHarness, HOUR, MINUTE, OWNER } from './testing';

const DAY = 24 * HOUR;

function harness(at = '2026-03-02T00:00:00Z') {
  const h = automationHarness(migratedTestDb());
  h.clock.set(Date.parse(at));
  onTestFinished(async () => {
    await h.down();
    h.close();
  });
  return h;
}
const times = (rows: { scheduled_at: number | null }[]) =>
  rows.map((row) => new Date(row.scheduled_at ?? 0).toISOString().slice(5, 16));

it('L18 AC 1: a weekday schedule fires each weekday at its local hour and never on a weekend', async () => {
  const h = harness('2026-03-01T00:00:00Z');
  const id = await h.schedule(h.addAgent(), '0 9 * * 1-5', { on: { tz: 'America/Sao_Paulo' } });
  for (let hour = 0; hour < 30 * 24; hour += 1) {
    h.clock.advance(HOUR);
    await h.automations.idle();
    if (h.runs(id).some((run) => run.status === 'running')) await h.end();
  }
  const runs = h.runs(id);
  expect(runs).toHaveLength(21);
  for (const { scheduled_at: at, status } of runs) {
    const date = new Date(at ?? 0);
    expect(status).toBe('success');
    expect(date.getUTCHours()).toBe(12);
    expect([0, 6]).not.toContain(date.getUTCDay());
  }
});

it('L18 AC 2: a stop between the row and its run, or inside a precheck, starts one run after boot', async () => {
  const h = harness();
  const id = await h.schedule(h.addAgent(), '0 * * * *');
  // The dispatcher starts in a later turn, so the Core stops here after the commit of the row.
  h.clock.advance(HOUR);
  const stopped = h.down();
  expect(h.runs(id)).toMatchObject([{ status: 'queued', run_id: null }]);
  await stopped;
  expect(h.starts).toHaveLength(0);
  await h.up();
  expect(h.starts).toHaveLength(1);
  expect(h.runs(id)).toMatchObject([{ status: 'running' }]);
  await h.end();

  await h.service.setPrecheck({ id, argv: ['probe'] } as never, OWNER);
  h.state.hang = true;
  h.clock.advance(HOUR);
  await h.turn();
  expect(h.runs(id)[1]).toMatchObject({ status: 'prechecking' });
  await h.down();
  h.state.hang = false;
  const started = h.starts.length;
  await h.up();
  expect(h.state.prechecks).toBe(2);
  expect(h.starts.length - started).toBe(1);
  expect(h.runs(id)).toMatchObject([{ status: 'success' }, { status: 'running' }]);
  await h.restart();
  expect(h.starts.length - started).toBe(1);
});

it('L18 AC 3: two schedulers over one database record one row per occurrence', async () => {
  const h = harness();
  const id = await h.schedule(h.addAgent(), '0 * * * *');
  const other = h.boot();
  h.clock.advance(HOUR);
  await h.flush();
  await other.idle();
  expect(h.runs(id)).toHaveLength(1);
  expect(h.starts).toHaveLength(1);
  other.workEvents.stop();
  await other.stop();
});

it('L18 AC 4: after three days away each policy starts what it promises and reports the rest once', async () => {
  const h = harness();
  const agent = h.addAgent();
  const daily = (missed: string, catchUpMax = 3) =>
    h.schedule(agent, '0 9 * * *', { on: { missed, catchUpMax } });
  // Ten days, so five are more than the policy of two allows and all are within a week.
  const skip = await daily('skip');
  const once = await daily('run-once');
  const two = await daily('catch-up', 2);
  const five = await h.schedule(agent, '0 9,21 * * *', {
    on: { missed: 'catch-up', catchUpMax: 5 },
  });
  await h.down();
  h.clock.set(h.clock.now() + 3 * DAY);
  await h.up();
  for (let i = 0; i < 6; i += 1)
    for (const { runId } of h.starts.slice()) {
      if (h.finals.has(runId)) continue;
      await h.end({}, runId);
    }
  const shape = (id: string) =>
    h
      .runs(id)
      .map(({ status, cause, missed_count: n, skip_reason: reason }) =>
        status === 'skipped' ? `${String(reason)}:${String(n)}` : `${cause}:${status}`,
      );
  expect(shape(skip)).toEqual(['missed:3']);
  expect(shape(once)).toEqual(['missed:2', 'catch-up:success']);
  expect(times(h.runs(once).slice(1))).toEqual(['03-04T09:00']);
  expect(shape(two)).toEqual(['missed:1', 'catch-up:success', 'catch-up:success']);
  expect(shape(five)).toEqual(['missed:1', ...Array<string>(5).fill('catch-up:success')]);
  const caught = h.runs(five).slice(1);
  expect(times(caught)).toEqual([
    '03-02T21:00',
    '03-03T09:00',
    '03-03T21:00',
    '03-04T09:00',
    '03-04T21:00',
  ]);
  const started = caught.map((run) => run.started_at ?? 0);
  expect(started).toEqual([...started].sort((a, b) => a - b));
  expect(h.row(skip).last_scheduled_at).toBe(Date.parse('2026-03-04T09:00:00Z'));
  const count = () => [skip, once, two, five].map((id) => h.runs(id).length);
  const rows = count();
  h.automations.resumed();
  await h.restart();
  expect(count()).toEqual(rows);
});

it('L18 AC 4: an absence longer than a week is forgotten beyond the week', async () => {
  const h = harness();
  const id = await h.schedule(h.addAgent(), '0 9 * * *', { on: { missed: 'skip' } });
  await h.down();
  h.clock.set(h.clock.now() + 30 * DAY);
  await h.up();
  expect(h.runs(id)).toMatchObject([{ skip_reason: 'missed', missed_count: 7 }]);
});

it('L18 AC 5: the scheduler fires a skipped time after the gap, a repeated one once and an hourly one twice', async () => {
  const h = harness('2026-03-08T06:00:00Z');
  const agent = h.addAgent();
  const on = { tz: 'America/New_York' };
  const spring = await h.schedule(agent, '30 2 * * *', { on });
  await h.pass(3 * HOUR);
  expect(times(h.runs(spring))).toEqual(['03-08T07:00']);

  const f = harness('2026-11-01T04:50:00Z');
  const other = f.addAgent();
  const fall = await f.schedule(other, '30 1 * * *', { on });
  const hourly = await f.schedule(other, '15 * * * *', { on: { ...on, overlap: 'queue' } });
  await f.pass(3 * HOUR);
  expect(times(f.runs(fall))).toEqual(['11-01T05:30']);
  expect(times(f.runs(hourly))).toEqual(['11-01T05:15', '11-01T06:15', '11-01T07:15']);
});

it('L18 AC 6: a clock set back fires nothing twice, and one set forward follows the missed policy', async () => {
  const h = harness('2026-03-02T11:30:00Z');
  const id = await h.schedule(h.addAgent(), '0 * * * *', { on: { missed: 'run-once' } });
  await h.pass(HOUR);
  await h.end();
  expect(times(h.runs(id))).toEqual(['03-02T12:00']);
  h.jump(-2 * HOUR);
  await h.pass(90 * MINUTE);
  expect(h.runs(id)).toHaveLength(1);
  await h.pass(65 * MINUTE);
  expect(times(h.runs(id))).toEqual(['03-02T12:00', '03-02T13:00']);
  await h.end();
  h.jump(5 * HOUR);
  await h.pass(2 * MINUTE);
  expect(h.runs(id).slice(2)).toMatchObject([
    { skip_reason: 'missed', missed_count: 4 },
    { cause: 'catch-up', status: 'running' },
  ]);
});

it('L18 AC 7: overlap skips by default, and a queue holds three', async () => {
  const h = harness();
  const agent = h.addAgent();
  const skip = await h.schedule(agent, '*/10 * * * *');
  const queue = await h.schedule(agent, '*/10 * * * *', { on: { overlap: 'queue' } });
  for (let i = 0; i < 5; i += 1) {
    h.clock.advance(10 * MINUTE);
    await h.flush();
    // The first run of both waits for a person, so it is neither over nor out of time.
    if (i === 0)
      h.db.write(({ conn }) => conn.prepare("update runs set status = 'waiting_approval'").run());
  }
  const shape = (id: string) => h.runs(id).map((run) => run.skip_reason ?? run.status);
  expect(shape(skip)).toEqual(['running', 'overlap', 'overlap', 'overlap', 'overlap']);
  expect(shape(queue)).toEqual(['running', 'queued', 'queued', 'queued', 'overlap']);
  await h.end({}, h.runs(queue)[0]?.run_id ?? '');
  expect(shape(queue)).toEqual(['success', 'running', 'queued', 'queued', 'overlap']);
});

it('what waits behind a run ends when a person turns the automation off', async () => {
  const h = harness();
  const agent = h.addAgent();
  const id = await h.schedule(agent, '*/10 * * * *', { on: { overlap: 'queue' } });
  h.clock.advance(10 * MINUTE);
  await h.flush();
  h.db.write(({ conn }) => conn.prepare("update runs set status = 'waiting_approval'").run());
  h.clock.advance(10 * MINUTE);
  await h.flush();
  h.service.setEnabled({ id, enabled: false } as never, OWNER);
  await h.end({}, h.runs(id)[0]?.run_id ?? '');
  expect(h.runs(id).map((run) => run.status)).toEqual(['success', 'cancelled']);
});

it('L18 AC 8: the 21st run of an hour is refused in one row that the next refusals share', async () => {
  const h = harness();
  const id = await h.schedule(h.addAgent(), '0 0 1 1 *', { maxRunsPerHour: 20 });
  for (let i = 0; i < 20; i += 1) {
    await h.service.runNow({ id } as never, OWNER);
    await h.flush();
    await h.end();
  }
  await expect(h.service.runNow({ id } as never, OWNER)).rejects.toMatchObject({
    code: 'automation.rate_limited',
  });
  // The limit of the workspace, over all automations.
  h.settings.maxRunsPerHour = 20;
  const often = await h.schedule(h.addAgent('Hugo'), '*/5 * * * *');
  await h.pass(16 * MINUTE);
  expect(h.runs(often)).toMatchObject([
    { status: 'skipped', skip_reason: 'rate-limit', missed_count: 3 },
  ]);
  await h.pass(HOUR);
  expect(h.runs(often)[1]?.run_id).toMatch(/^run_/);
});

it('L18 AC 9: five failures in a row pause it, a success resets the count, and turning it on starts over', async () => {
  const h = harness();
  const id = await h.schedule(h.addAgent(), '0 * * * *');
  const fail = async () => {
    h.clock.advance(HOUR);
    await h.flush();
    await h.end({ status: 'failed', code: 'provider.unavailable' });
  };
  for (let i = 0; i < 4; i += 1) await fail();
  h.clock.advance(HOUR);
  await h.flush();
  await h.end();
  expect(h.row(id).consecutive_failures).toBe(0);
  for (let i = 0; i < 5; i += 1) await fail();
  expect(h.row(id)).toMatchObject({ enabled: 0, paused_reason: 'failures', next_run_at: null });
  expect(h.eventsNamed('automation.paused')).toMatchObject([{ reason: 'failures' }]);
  const count = h.runs(id).length;
  await h.pass(3 * HOUR, HOUR);
  expect(h.runs(id)).toHaveLength(count);
  h.service.setEnabled({ id, enabled: true } as never, OWNER);
  expect(h.row(id)).toMatchObject({ enabled: 1, paused_reason: null, consecutive_failures: 0 });
  await fail();
  expect(h.row(id)).toMatchObject({ enabled: 1, consecutive_failures: 1 });
});

it('L18 AC 10: time spent paused, or before a schedule existed, is never made up for', async () => {
  const h = harness();
  const id = await h.schedule(h.addAgent(), '0 9 * * *', { on: { missed: 'catch-up' } });
  h.service.setEnabled({ id, enabled: false } as never, OWNER);
  h.clock.set(h.clock.now() + 3 * DAY);
  h.service.setEnabled({ id, enabled: true } as never, OWNER);
  await h.restart();
  expect(h.runs(id)).toEqual([]);

  h.clock.set(h.clock.now() + 12 * HOUR);
  await h.service.update(
    {
      id,
      patch: { trigger: { kind: 'schedule', cron: '0 8 * * *', tz: 'UTC' } },
    } as never,
    OWNER,
  );
  await h.restart();
  expect(h.runs(id)).toEqual([]);
  // What the edit left out is unchanged.
  expect(h.row(id)).toMatchObject({ missed_policy: 'catch-up', overlap: 'skip' });

  const made = await h.schedule(h.addAgent('Hugo'), '0 7 * * *');
  await h.restart();
  expect(h.runs(made)).toEqual([]);
});

it('L18 AC 24: a paused agent skips each occurrence, and nothing is caught up when it resumes', async () => {
  const h = harness();
  const agent = h.addAgent();
  const id = await h.schedule(agent, '0 * * * *', { on: { missed: 'catch-up' } });
  const set = (state: 'active' | 'paused') =>
    h.agents.set(agent, { name: 'Ada', state, maxRunSeconds: null });
  set('paused');
  await h.pass(3 * HOUR, HOUR);
  expect(h.runs(id).map((run) => run.skip_reason)).toEqual(Array(3).fill('agent-paused'));
  expect(h.starts).toHaveLength(0);
  set('active');
  await h.restart();
  await h.pass(30 * MINUTE);
  expect(h.runs(id)).toHaveLength(3);
  await h.pass(30 * MINUTE);
  expect(h.starts).toHaveLength(1);
});

it('L18 §5.1: a schedule whose scan fails is tried once a minute and delays no other', async () => {
  const h = harness();
  const [one, other] = [h.addAgent(), h.addAgent('Hugo')];
  const failing = await h.schedule(one, '1 * * * *');
  const fine = await h.schedule(other, '1 * * * *');
  const read = h.agents.get.bind(h.agents);
  const spy = vi.spyOn(h.agents, 'get').mockImplementation((id) => {
    if (id === one) throw new Error('database is locked');
    return read(id);
  });
  const lines = () =>
    h.sink.records.filter(({ msg }) => msg === 'automation schedule could not be read').length;
  h.clock.advance(MINUTE);
  await h.flush();
  expect(lines()).toBe(1);
  expect(h.runs(fine)).toMatchObject([{ status: 'running', scheduled_at: h.now() }]);
  await h.pass(3 * MINUTE, 1_000);
  expect(lines()).toBe(4);
  expect(h.runs(failing)).toEqual([]);
  expect(h.row(failing)).toMatchObject({ enabled: 1 });
  spy.mockRestore();
  await h.pass(MINUTE, 1_000);
  expect(h.runs(failing)).toHaveLength(1);
});
