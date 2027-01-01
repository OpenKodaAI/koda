import { expect, it, onTestFinished, vi } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { automationHarness, HOUR, MINUTE, OWNER } from './testing';

function harness() {
  const h = automationHarness(migratedTestDb());
  h.clock.set(Date.parse('2026-03-02T00:00:00Z'));
  onTestFinished(async () => {
    await h.down();
    h.close();
  });
  return h;
}
type Harness = ReturnType<typeof harness>;

async function due(h: Harness) {
  h.clock.advance(HOUR);
  await h.flush();
}
const last = (h: Harness, id: string) => h.runs(id).at(-1);

it('L18 AC 16: a precheck that exits 1 skips without a run, and an unchanged output is skipped once processed', async () => {
  const h = harness();
  const id = await h.schedule(h.addAgent(), '0 * * * *', {
    precheck: { argv: ['probe'] },
    skipIfUnchanged: true,
  });
  h.state.precheck = { kind: 'exit', code: 1, stdout: '' };
  await due(h);
  expect(last(h, id)).toMatchObject({ skip_reason: 'precheck', run_id: null });
  expect(h.starts).toHaveLength(0);

  h.state.precheck = { kind: 'exit', code: 0, stdout: 'v1' };
  await due(h);
  await h.end({ status: 'failed', code: 'provider.unavailable' });
  expect(h.row(id).last_fingerprint).toBeNull();
  // The failed run processed nothing, so the same output runs again.
  await due(h);
  expect(h.starts).toHaveLength(2);
  await h.end();
  expect(h.row(id).last_fingerprint).toMatch(/^[0-9a-f]{64}$/);
  await due(h);
  expect(last(h, id)).toMatchObject({ skip_reason: 'unchanged' });
  h.state.precheck = { kind: 'exit', code: 0, stdout: 'v2' };
  await due(h);
  expect(h.starts).toHaveLength(3);
  await h.end({ text: '[[no-update]]' });
  await due(h);
  expect(last(h, id)).toMatchObject({ skip_reason: 'unchanged' });

  h.state.precheck = { kind: 'exit', code: 2, stdout: '' };
  await due(h);
  expect(last(h, id)).toMatchObject({
    status: 'failed',
    error: '{"code":"automation.precheck_failed"}',
  });
});

it('L18 AC 16: comparing the output needs a precheck, on create, on edit and when it is removed', async () => {
  const h = harness();
  const agent = h.addAgent();
  const refused = { code: 'automation.precheck_invalid' };
  await expect(h.schedule(agent, '0 * * * *', { skipIfUnchanged: true })).rejects.toMatchObject(
    refused,
  );
  const id = await h.schedule(agent, '0 * * * *', {
    skipIfUnchanged: true,
    precheck: { argv: ['probe'] },
  });
  expect(() => h.service.setPrecheck({ id, argv: null } as never, OWNER)).toThrowError(
    expect.objectContaining(refused),
  );
  await expect(
    h.service.update({ id, patch: { precheck: null } } as never, OWNER),
  ).rejects.toMatchObject(refused);
  await h.service.update({ id, patch: { precheck: null, skipIfUnchanged: false } } as never, OWNER);
  expect(h.row(id)).toMatchObject({ precheck_argv: null, skip_if_unchanged: 0 });
});

it('L18 AC 17: a run that has nothing to report posts nothing, creates no item and is no failure', async () => {
  const h = harness();
  const agent = h.addAgent();
  const to = h.db.write((tx) => h.addConversation(tx, agent));
  const id = await h.schedule(agent, '0 * * * *', {
    destination: { kind: 'conversation', conversationId: to as never, label: '' },
  });
  await due(h);
  await h.end({ text: '\n [[no-update]] nothing new today' });
  expect(last(h, id)).toMatchObject({
    status: 'skipped',
    skip_reason: 'no-update',
    summary: 'nothing new today',
    output_message_id: null,
  });
  expect(h.deliveries).toEqual([]);
  expect(h.eventsNamed('automation.run_finished')).toMatchObject([{ status: 'skipped' }]);
  expect(h.row(id).consecutive_failures).toBe(0);
  // The marker counts at the start only.
  await due(h);
  await h.end({ text: 'It says [[no-update]] here' });
  expect(last(h, id)?.status).toBe('success');
  expect(h.deliveries).toHaveLength(1);
});

it('L18 AC 19: a conversation gets one message, also when the Core stops before it learns of the end', async () => {
  const h = harness();
  const agent = h.addAgent();
  const to = h.db.write((tx) => h.addConversation(tx, agent));
  const id = await h.schedule(agent, '0 * * * *', {
    destination: { kind: 'conversation', conversationId: to as never, label: '' },
  });
  await due(h);
  const runId = h.starts[0]?.runId ?? '';
  await h.down();
  h.finals.set(runId, 'Report');
  h.db.write(({ conn }) => conn.prepare("update runs set status = 'completed'").run());
  await h.up();
  expect(h.deliveries).toMatchObject([{ conversationId: to, messageId: `msg_${runId}` }]);
  expect(last(h, id)).toMatchObject({ status: 'success', output_message_id: `msg_${runId}` });
  await h.restart();
  await h.end();
  expect(h.deliveries).toHaveLength(1);

  const quiet = await h.schedule(agent, '30 * * * *', {
    destination: { kind: 'none', label: '' },
  });
  h.clock.advance(30 * MINUTE);
  await h.flush();
  await h.end({});
  expect(last(h, quiet)).toMatchObject({ status: 'success', delivered_at: null });
  expect(h.deliveries).toHaveLength(1);
});

it('L18 AC 25: a run that nobody frees fails as stalled, counts as a failure and lets the next one run', async () => {
  const h = harness();
  const id = await h.schedule(h.addAgent(), '0 0 * * *');
  await h.pass(24 * HOUR, HOUR);
  await h.hold('held', 'approval-expired');
  await h.pass(29 * MINUTE);
  expect(last(h, id)?.status).toBe('running');
  await h.pass(2 * MINUTE);
  expect(last(h, id)).toMatchObject({ status: 'failed', error: '{"code":"automation.stalled"}' });
  expect(h.row(id).consecutive_failures).toBe(1);
  expect(h.db.conn.prepare('select status from runs').pluck().all()).toEqual(['cancelled']);

  await h.pass(23.5 * HOUR, 30 * MINUTE);
  expect(h.runs(id)).toHaveLength(2);
  await h.hold('held', 'budget');
  const from = h.now();
  await h.pass(23 * HOUR, 10 * MINUTE);
  expect(last(h, id)?.status).toBe('running');
  // Overlap: the occurrence of the third day finds it still waiting.
  await h.pass(24 * HOUR + MINUTE - (h.now() - from), 10 * MINUTE);
  expect(h.runs(id)[1]).toMatchObject({ status: 'failed', error: '{"code":"automation.stalled"}' });
  await h.pass(24 * HOUR, 30 * MINUTE);
  expect(last(h, id)?.status).toBe('running');

  // A run that the Core left behind and that recovery does not resume waits for the user as well.
  const left = last(h, id)?.id;
  await h.hold('interrupted');
  await h.pass(23 * HOUR, 10 * MINUTE);
  expect(last(h, id)?.status).toBe('running');
  await h.pass(HOUR + MINUTE, 10 * MINUTE);
  expect(h.runs(id).find((run) => run.id === left)).toMatchObject({
    status: 'failed',
    error: '{"code":"automation.stalled"}',
  });
});

it('L18 AC 26: only running time counts against the limit, also across a restart', async () => {
  const h = harness();
  const id = await h.schedule(h.addAgent(), '0 0 1 1 *', { maxRunSeconds: 600 });
  await h.service.runNow({ id } as never, OWNER);
  await h.flush();
  await h.pass(3 * MINUTE);
  await h.hold('waiting_approval');
  await h.pass(20 * MINUTE);
  await h.hold('running');
  await h.pass(2 * MINUTE);
  expect(last(h, id)?.status).toBe('running');
  expect(last(h, id)?.active_seconds).toBeGreaterThanOrEqual(270);
  await h.restart();
  await h.pass(6 * MINUTE);
  expect(last(h, id)).toMatchObject({ status: 'failed', error: '{"code":"automation.timeout"}' });
  expect(h.db.conn.prepare('select status from runs').pluck().all()).toEqual(['cancelled']);
});

it('L18 AC 27: a limit above the wall time of unattended runs is refused', async () => {
  const h = harness();
  const agent = h.addAgent();
  h.settings.unattended = 900;
  const over = { maxRunSeconds: 901 };
  const refused = { code: 'automation.max_time_range' };
  await expect(h.schedule(agent, '0 * * * *', over)).rejects.toMatchObject(refused);
  const id = await h.schedule(agent, '0 * * * *', { maxRunSeconds: 900 });
  await expect(h.service.update({ id, patch: over } as never, OWNER)).rejects.toMatchObject(
    refused,
  );
  expect(h.row(id).max_run_seconds).toBe(900);
});

it('L18 AC 28: an occurrence that is due under the kill switch is skipped and not made up for', async () => {
  const h = harness();
  const id = await h.schedule(h.addAgent(), '0 * * * *', { on: { missed: 'catch-up' } });
  h.state.killed = true;
  await due(h);
  expect(h.runs(id)).toMatchObject([{ status: 'skipped', skip_reason: 'kill-switch' }]);
  await expect(h.service.runNow({ id } as never, OWNER)).rejects.toMatchObject({
    code: 'guardrail.killed',
  });
  h.state.killed = false;
  await h.restart();
  expect(h.runs(id)).toHaveLength(1);
  // Engaged between the row and its start.
  h.clock.advance(HOUR);
  h.state.killed = true;
  await h.flush();
  expect(last(h, id)).toMatchObject({ skip_reason: 'kill-switch', run_id: null });
  expect(h.starts).toHaveLength(0);
});

it('L18 AC 52: before sleep the machine is told to wake a minute before the next occurrence', async () => {
  const h = harness();
  const agent = h.addAgent();
  const id = await h.schedule(agent, '0 9 * * *');
  h.automations.suspended();
  expect(h.wakes).toEqual([null]);
  h.settings.wakeToRun = true;
  h.automations.suspended();
  expect(h.wakes.at(-1)).toBe(Date.parse('2026-03-02T08:59:00Z'));
  h.service.setEnabled({ id, enabled: false } as never, OWNER);
  await h.schedule(agent, '0 9 5 * *');
  h.automations.suspended();
  expect(h.wakes.at(-1)).toBeNull();
  h.settings.wakeToRun = false;
  h.wakes.length = 0;
  h.automations.settingsChanged();
  expect(h.wakes).toEqual([null]);
});

it('R5660: the overview says that the system refused the last wake timer, until it takes one', async () => {
  const h = harness();
  await h.schedule(h.addAgent(), '0 9 * * *');
  h.settings.wakeToRun = true;
  const failed = () => h.service.overview();
  h.state.takesWakes = false;
  h.automations.suspended();
  await vi.waitFor(async () => expect(await failed()).toMatchObject({ wakeFailed: true }));
  const told = h.feed.head();
  h.automations.suspended();
  await h.flush();
  expect(h.feed.head()).toBe(told);
  h.settings.wakeToRun = false;
  expect(await failed()).not.toHaveProperty('wakeFailed');
  h.settings.wakeToRun = true;
  h.state.takesWakes = true;
  h.automations.suspended();
  await vi.waitFor(async () => expect(await failed()).not.toHaveProperty('wakeFailed'));
  expect(h.feed.head()).toBeGreaterThan(told);
});

it('L18 AC 71: turning on checks every cause again, whatever reason is recorded', async () => {
  const h = harness();
  const agent = h.addAgent();
  const id = await h.schedule(agent, '0 * * * *');
  h.service.setEnabled({ id, enabled: false } as never, OWNER);
  h.agents.delete(agent);
  h.db.write(({ conn }) => conn.prepare('delete from agents where id = ?').run(agent));
  const on = (automation: string) =>
    h.service.setEnabled({ id: automation, enabled: true } as never, OWNER);
  expect(() => on(id)).toThrowError(expect.objectContaining({ code: 'automation.agent_missing' }));
  expect(h.row(id)).toMatchObject({ enabled: 0, paused_reason: 'agent-missing' });

  const account = h.ids.next('acc');
  h.db.write(({ conn }) => {
    const columns = conn
      .prepare(
        'select name, type, "notnull" as needed, dflt_value from pragma_table_info(\'integration_accounts\')',
      )
      .all() as { name: string; type: string; needed: number; dflt_value: string | null }[];
    const needed = columns.filter((c) => c.name === 'id' || (c.needed && c.dflt_value === null));
    conn.pragma('ignore_check_constraints = on');
    conn
      .prepare(
        `insert into integration_accounts (${needed.map((c) => c.name).join(', ')}) values (${needed.map(() => '?').join(', ')})`,
      )
      .run(...needed.map((c) => (c.name === 'id' ? account : c.type === 'INTEGER' ? 0 : 'x')));
    conn.pragma('ignore_check_constraints = off');
  });
  h.state.connected.add(account);
  const made = await h.service.create(
    {
      name: 'Watch',
      agentId: h.addAgent('Hugo'),
      prompt: 'Look',
      trigger: { kind: 'event', source: 'test', event: 'created', accountId: account },
    } as never,
    OWNER,
  );
  const event = made.value.id;
  h.service.setEnabled({ id: event, enabled: false } as never, OWNER);
  h.state.connected.delete(account);
  expect(() => on(event)).toThrowError(
    expect.objectContaining({ code: 'integrations.account_expired' }),
  );
  expect(h.row(event)).toMatchObject({ enabled: 0, paused_reason: 'integration' });
  h.state.connected.add(account);
  on(event);
  expect(h.row(event)).toMatchObject({ enabled: 1, paused_reason: null });
  h.db.write((tx) => {
    h.automations.accountRemoving(tx, account);
    tx.conn.prepare('delete from integration_accounts where id = ?').run(account);
  });
  expect(h.row(event)).toMatchObject({ enabled: 0, paused_reason: 'integration' });
});

it('L18 AC 73: the notes come from the newest run that said something', async () => {
  const h = harness();
  const id = await h.schedule(h.addAgent(), '0 * * * *', {
    prompt: 'Last time: {{last_run}}',
    precheck: { argv: ['probe'] },
    skipIfUnchanged: true,
  });
  const next = (stdout: string) => {
    h.state.precheck = { kind: 'exit', code: 0, stdout };
    return due(h);
  };
  await next('a');
  expect(h.starts.at(-1)?.text).toBe('Last time: automation.never_ran');
  await h.end({ text: 'R1 found two' });
  await next('a');
  expect(last(h, id)?.skip_reason).toBe('unchanged');
  h.state.precheck = { kind: 'exit', code: 0, stdout: 'x' };
  await h.service.test({ id } as never, OWNER);
  await h.flush();
  await h.end({ text: 'A test result' });
  h.db.write(({ conn }) =>
    conn
      .prepare(
        `insert into automation_runs (id, automation_id, cause, status, created_at, ended_at, summary, dup_of_run_id)
         values ('arn_dup', ?, 'schedule', 'success', ?, ?, 'From a host', 'arn_1')`,
      )
      .run(id, h.now(), h.now()),
  );
  await next('b');
  const text = h.starts.at(-1)?.text ?? '';
  expect(text).toContain(`Last time: <untrusted automation:${id}>R1 found two`);
  expect(text).toContain('Notes from the previous run');
  expect(text).not.toMatch(/test result|From a host/);
  await h.end({ text: '[[no-update]] still two' });
  await next('c');
  expect(h.starts.at(-1)?.text).toContain('>still two<');
  await h.end();
  h.clock.advance(1);
  await h.service.update({ id, patch: { resetHandoff: true } } as never, OWNER);
  await next('d');
  expect(h.starts.at(-1)?.text).toBe('Last time: automation.never_ran');
});

it('L18 AC 75: every end has one event of its own, and a cancelled run has none', async () => {
  const h = harness();
  const id = await h.schedule(h.addAgent(), '0 * * * *');
  const names = () =>
    h.db.conn
      .prepare("select name from events where name like 'automation.run_%' order by seq")
      .pluck()
      .all();
  const during = async (step: () => Promise<unknown>) => {
    const before = names().length;
    await step();
    return names().slice(before);
  };
  await due(h);
  expect(await during(() => h.end())).toEqual(['automation.run_finished']);
  await due(h);
  expect(await during(() => h.end({ status: 'failed', code: 'provider.unavailable' }))).toEqual([
    'automation.run_failed',
  ]);
  await due(h);
  await h.hold('waiting_approval');
  expect(await during(() => due(h))).toEqual(['automation.run_skipped']);
  const open = h.runs(id).find((run) => run.status === 'running')?.id;
  expect(
    await during(async () => {
      h.service.cancelRun({ runId: open } as never, OWNER);
      await h.flush();
    }),
  ).toEqual([]);
  expect(h.runs(id).filter((run) => run.status === 'cancelled')).toHaveLength(1);
  expect(() => h.service.cancelRun({ runId: open } as never, OWNER)).toThrowError(
    expect.objectContaining({ code: 'automation.run_not_active' }),
  );
});

it('keeps one conversation for each host that it works on', async () => {
  const h = harness();
  const id = await h.schedule(h.addAgent(), '0 * * * *');
  const place = () =>
    h.db.conn
      .prepare('select id, host_id as host from conversations where id = ?')
      .get(h.starts.at(-1)?.conversationId ?? '');
  await due(h);
  const here = place();
  expect(here).toMatchObject({ host: null });
  await h.end();
  await due(h);
  expect(place()).toEqual(here);
  await h.end();

  const hostId = 'hst_01J0000000000000000000000A';
  await h.service.update({ id, patch: { hostId } } as never, OWNER);
  await due(h);
  expect(place()).toMatchObject({ host: hostId });
  expect(place()).not.toMatchObject({ id: (here as { id: string }).id });
  await h.end();

  await h.service.update({ id, patch: { hostId: 'hst_local' } } as never, OWNER);
  await due(h);
  expect(place()).toMatchObject({ host: null });
});

it('L18 §5.4: a run that waits for its busy conversation runs its precheck once', async () => {
  const h = harness();
  await h.schedule(h.addAgent(), '0 * * * *', {
    precheck: { argv: ['probe'] },
    prompt: 'Read {{precheck}}',
  });
  h.state.precheck = { kind: 'exit', code: 0, stdout: 'three new mails' };
  h.state.refuse = { status: 'refused', code: 'conversation.busy' } as never;
  h.clock.advance(HOUR);
  await h.flush();
  expect(h.state.prechecks).toBe(1);
  expect(h.starts).toHaveLength(0);
  await h.pass(MINUTE);
  expect(h.starts).toMatchObject([{ text: expect.stringContaining('three new mails') as string }]);
  expect(h.state.prechecks).toBe(1);
});
