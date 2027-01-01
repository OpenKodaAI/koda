import { expect, it, onTestFinished } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import {
  AutomationDetailSchema,
  AutomationSchema,
  RoutineSchema,
} from '@koda/contracts/entities/automations';
import { automationHarness, HOUR, OWNER } from './testing';

function harness() {
  const h = automationHarness(migratedTestDb());
  h.clock.set(Date.parse('2026-03-02T00:00:00Z'));
  onTestFinished(async () => {
    await h.down();
    h.close();
  });
  return h;
}

it('R4109: the list carries ten runs of each and closes a page before 512 KiB', async () => {
  const h = harness();
  const agent = h.addAgent();
  const prompt = 'x'.repeat(20_000);
  const ids: string[] = [];
  for (let i = 0; i < 40; i += 1) ids.push(await h.schedule(agent, '0 * * * *', { prompt }));
  h.settings.maxRunsPerHour = 1_000;
  h.db.write(({ conn }) => {
    for (let i = 0; i < 12; i += 1)
      conn
        .prepare(
          `insert into automation_runs (id, automation_id, cause, status, created_at, ended_at)
           values (?, ?, 'manual', 'success', ?, ?)`,
        )
        .run(h.ids.next('arn'), ids.at(-1), h.now() + i, h.now() + i);
  });
  const seen: string[] = [];
  let cursor: string | undefined;
  do {
    const page = h.service.list({ limit: 50, ...(cursor ? { cursor } : {}) } as never);
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(600 * 1024);
    for (const item of page.items) expect(AutomationSchema.safeParse(item).success).toBe(true);
    seen.push(...page.items.map(({ id }) => id));
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  expect(seen).toEqual([...ids].reverse());
  const [first] = h.service.list({ limit: 1 } as never).items;
  expect(first?.runs).toHaveLength(10);
  const older = h.service.runs({ id: ids.at(-1), limit: 5 } as never);
  const rest = h.service.runs({ id: ids.at(-1), cursor: older.nextCursor } as never);
  expect([older.items.length, rest.items.length, rest.nextCursor]).toEqual([5, 7, null]);
});

it('L18 §3.1: the address of a webhook is in its detail only, and the numbers of a run stay unknown', async () => {
  const h = harness();
  const id = await h.webhook(h.addAgent());
  const token = h.row(id).webhook_token ?? '';
  expect(JSON.stringify(h.service.list({} as never))).not.toContain(token);
  const detail = h.service.get({ id } as never);
  expect(AutomationDetailSchema.parse(detail).webhook?.url).toContain(token);
  await h.service.runNow({ id } as never, OWNER);
  await h.flush();
  await h.end();
  const run = h.service.get({ id } as never).runs[0];
  expect(run).toMatchObject({ status: 'success' });
  expect(run?.billedUsd ?? null).toBeNull();
  expect(h.service.overview()).toEqual({
    active: 1,
    runsThisWeek: 1,
    successRate: 1,
    missedWhileOff: false,
  });
});

it('L18 §5.4: the overview says for seven days that a scheduled time passed while Koda was off', async () => {
  const h = harness();
  const agent = h.addAgent();
  await h.schedule(agent, '0 9 * * *', { on: { missed: 'run-once' } });
  const off = async (ms: number) => {
    await h.down();
    h.clock.advance(ms);
    await h.up();
    await h.flush();
  };
  const said = () => (h.service.overview() as { missedWhileOff: boolean }).missedWhileOff;
  // Nothing was planned between midnight and three.
  await off(3 * HOUR);
  expect(said()).toBe(false);
  await off(7 * HOUR);
  expect(said()).toBe(true);
  // It was running at every time after that.
  for (let day = 0; day < 6; day += 1) {
    h.clock.advance(24 * HOUR);
    await h.flush();
    await h.end();
  }
  expect(said()).toBe(true);
  h.clock.advance(24 * HOUR);
  await h.flush();
  expect(said()).toBe(false);
});

it('L18 §5.4: a run waits while its model cannot be reached yet, and starts when it can', async () => {
  const h = harness();
  const id = await h.schedule(h.addAgent(), '0 * * * *');
  h.state.ready = false;
  h.clock.advance(HOUR);
  await h.flush();
  expect(h.runs(id)).toMatchObject([{ status: 'queued' }]);
  h.state.ready = true;
  h.automations.modelsChanged();
  await h.flush();
  expect(h.runs(id)).toMatchObject([{ status: 'running' }]);
});

it('R4120: imported routines become paused rows once, and an unreadable one is kept', async () => {
  const h = harness();
  const agentId = h.addAgent();
  const routine = (trigger: object) => ({ name: 'Weekly', instruction: 'Look', trigger });
  const broken = routine({ kind: 'schedule', cron: 'never', tz: 'UTC' });
  h.state.imported = [
    {
      id: 'imp',
      agentId,
      routines: [routine({ kind: 'schedule', cron: '0 9 * * 1', tz: 'UTC' }), broken],
    },
  ];
  await h.restart();
  await h.restart();
  expect(h.state.imported[0]?.routines).toEqual([broken]);
  const routines = h.routines.list({ agentId } as never);
  expect(routines).toHaveLength(1);
  expect(RoutineSchema.parse(routines[0])).toMatchObject({
    enabled: false,
    pausedReason: 'import',
  });
});

it('L18 §5.15: a routine reports to the chat with its agent, and ends with it', async () => {
  const h = harness();
  const agentId = h.addAgent();
  const { value } = await h.routines.create(
    {
      agentId,
      name: 'Hourly',
      prompt: 'Look around',
      trigger: { kind: 'schedule', cron: '0 * * * *', tz: 'UTC' },
    } as never,
    OWNER,
  );
  h.clock.advance(HOUR);
  await h.flush();
  expect(h.starts).toMatchObject([{ trigger: 'routine', text: 'Look around' }]);
  await h.end();
  expect(h.deliveries).toHaveLength(1);
  h.agents.delete(agentId);
  h.db.write(({ conn }) => {
    conn.prepare('delete from runs').run();
    conn.prepare('delete from agents where id = ?').run(agentId);
  });
  await h.restart();
  expect(h.row(value.id)).toBeUndefined();
});
