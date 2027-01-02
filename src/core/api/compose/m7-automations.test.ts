import { createHmac } from 'node:crypto';
import { expect, it, onTestFinished, vi } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { seedSession } from '../../db/testing';
import { testKernel } from '../../kernel/testing';
import { createInProcessClient, fakeHostBridge, openTestCore } from '../testing';
import { desktopFixture, POLL, type Desktop } from './m4-fixture';
import { done } from './m4-proposal-fixture';
import { kodaPorts } from './runner-web';
import { device } from './m5-grants-fixture';
import { freePort } from './m7-events-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]), device);
const HOUR = 3_600_000;

const draft = (agentId: string, patch: object = {}) => ({
  name: 'Digest',
  agentId: agentId as never,
  prompt: 'Write the digest of today',
  trigger: { kind: 'schedule' as const, cron: '0 * * * *', tz: 'UTC' },
  ...patch,
});
interface Row {
  id: string;
  status: string;
  skip_reason: string | null;
  run_id: string | null;
  error: string | null;
}
const rows = (t: Desktop) =>
  t.db.prepare<[], Row>('select * from automation_runs order by rowid').all();
const count = (t: Desktop, sql: string) => t.db.prepare(sql).pluck().get() as number;

/** Waits for the automation run at `index` to reach `status`. */
async function reaches(t: Desktop, status: string, index = 0) {
  await expect
    .poll(() => {
      t.clock.advance(0);
      const row = rows(t)[index];
      return row && `${row.status} ${row.error ?? row.skip_reason ?? ''}`.trim();
    }, POLL)
    .toBe(status);
  return rows(t)[index] as Row;
}

it('L18 AC 2: killed after the queued row, and again after the run was made, one run happens', async () => {
  const t = await desktop();
  const { agent } = await t.chat();
  const { value } = await t.client.automations.create(draft(agent.id));
  expect(value).toMatchObject({ enabled: true, name: 'Digest' });
  t.clock.advance(HOUR);
  // Nothing was awaited since the row was stored, so nothing has started.
  expect(rows(t)).toMatchObject([{ status: 'queued', run_id: null }]);
  await t.restart(true);
  await t.load([done]);
  const { run_id: runId } = await reaches(t, 'success');
  expect(count(t, "select count(*) from runs where trigger = 'automation'")).toBe(1);
  expect(await t.calls()).toHaveLength(1);

  // The next one is killed in the turn in which its run was made.
  const until = t.clock.now() - (t.clock.now() % HOUR) + HOUR;
  t.clock.advance(until - t.clock.now());
  while (rows(t)[1]?.run_id === null) await Promise.resolve();
  expect(rows(t)[1]).toMatchObject({ status: 'running' });
  await t.restart(true);
  await t.load([done]);
  const second = await reaches(t, 'success', 1);
  expect(second.run_id).not.toBe(runId);
  expect(rows(t)).toHaveLength(2);
  expect(count(t, "select count(*) from runs where trigger = 'automation'")).toBe(2);
});

it('L18 AC 19, 75: the result reaches the chosen conversation once, and a failed run reaches the inbox', async () => {
  const t = await desktop();
  const { agent, conversationId } = await t.chat();
  await t.load([done]);
  const { value } = await t.client.automations.create(
    draft(agent.id, { destination: { kind: 'conversation', conversationId, label: 'Rune' } }),
  );
  const said = () =>
    t.db
      .prepare("select count(*) from messages where conversation_id = ? and author_kind = 'agent'")
      .pluck()
      .get(conversationId);
  const failed = () => count(t, "select count(*) from inbox_items where kind = 'failed'");
  await t.client.automations.runNow({ id: value.id });
  await reaches(t, 'success');
  expect(said()).toBe(1);
  expect(failed()).toBe(0);
  await t.restart(true);
  expect(said()).toBe(1);

  await t.client.automations.update({
    id: value.id,
    patch: { destination: { kind: 'none', label: '' } },
  });
  // The first call is tried again inside the run, which is no failure yet.
  await t.load([
    { error: { kind: 'overloaded' } },
    { error: { kind: 'context_length' }, delayMs: 60_000 },
  ]);
  await t.client.automations.runNow({ id: value.id });
  await expect.poll(async () => (t.clock.advance(1_000), (await t.calls()).length), POLL).toBe(2);
  expect(rows(t)[1]).toMatchObject({ status: 'running' });
  expect(failed()).toBe(0);
  await expect.poll(() => (t.clock.advance(1_000), rows(t)[1]?.status), POLL).toBe('failed');
  expect(said()).toBe(1);
  expect(failed()).toBe(1);
  await t.restart(true);
  t.clock.advance(1_000);
  expect(failed()).toBe(1);
});

it('L25 AC 44: a routine that worked says nothing in the inbox, and one that failed does', async () => {
  const t = await desktop();
  const { agent } = await t.chat();
  const { name, agentId, prompt, trigger } = draft(agent.id);
  const { value } = await t.client.routines.create({ name, agentId, prompt, trigger });
  const told = () =>
    t.db
      .prepare("select title_key from inbox_items where kind in ('automation', 'failed')")
      .pluck()
      .all();
  await t.load([done]);
  await t.client.automations.runNow({ id: value.id });
  await reaches(t, 'success');
  await t.load([{ error: { kind: 'context_length' } }]);
  await t.client.automations.runNow({ id: value.id });
  // The inbox reads the events in order, so it knew about the first run before.
  await expect
    .poll(() => (t.clock.advance(1_000), told()), POLL)
    .toEqual(['inbox.automation_failed']);
});

it('L18 AC 9: the fifth failure pauses the automation and leaves one item in the inbox', async () => {
  const t = await desktop();
  const { agent } = await t.chat();
  const { value } = await t.client.automations.create(
    draft(agent.id, { destination: { kind: 'none', label: '' } }),
  );
  for (let i = 0; i < 5; i += 1) {
    await t.load([{ error: { kind: 'context_length' } }]);
    t.clock.advance(HOUR - (t.clock.now() % HOUR));
    await expect.poll(() => (t.clock.advance(1_000), rows(t)[i]?.status), POLL).toBe('failed');
  }
  const automation = await t.client.automations.get({ id: value.id });
  expect(automation).toMatchObject({ enabled: false, pausedReason: 'failures' });
  const items = () =>
    t.db.prepare('select title_key, body_key, count, read_at from inbox_items').all();
  expect(items()).toEqual([
    {
      title_key: 'inbox.automation_paused',
      body_key: 'provider.bad_response',
      count: 6,
      read_at: null,
    },
  ]);
  await t.client.automations.setEnabled({ id: value.id, enabled: true });
  expect(await t.client.automations.get({ id: value.id })).toMatchObject({
    enabled: true,
  });
});

it('L25 §5.6: an automation that was deleted leaves nothing unread that opens it', async () => {
  const t = await desktop();
  const { agent } = await t.chat();
  const { value } = await t.client.automations.create(
    draft(agent.id, { destination: { kind: 'none', label: '' } }),
  );
  await t.load([{ error: { kind: 'context_length' } }]);
  t.clock.advance(HOUR - (t.clock.now() % HOUR));
  const unread = () =>
    t.db.prepare('select title_key from inbox_items where read_at is null').pluck().all();
  await expect
    .poll(() => (t.clock.advance(1_000), unread()), POLL)
    .toEqual(['inbox.automation_failed']);
  await t.client.automations.delete({ id: value.id });
  await expect.poll(unread, POLL).toEqual([]);
});

it('L18 AC 11: a sender with the revealed secret starts one run over HTTP, also after a restart', async () => {
  const t = await desktop();
  // Another test process may hold the default port.
  await t.client.settings.set({ key: 'automations.webhookPort', value: await freePort() });
  const { agent } = await t.chat();
  await t.load([done]);
  const { value } = await t.client.automations.create(
    draft(agent.id, {
      prompt: 'Read {{event}}',
      trigger: { kind: 'webhook' },
      destination: { kind: 'none', label: '' },
    }),
  );
  t.dialogs.confirmed = true;
  const { value: secret } = await t.client.automations.revealWebhookSecret({ id: value.id });
  const url = async () => {
    const automation = await t.client.automations.get({ id: value.id });
    return automation.webhook?.url ?? '';
  };
  const send = async (body: string, id: string, key = secret.secret) => {
    const at = String(Math.floor(t.clock.now() / 1000));
    const v1 = createHmac('sha256', key).update(`${at}.${body}`).digest('hex');
    // eslint-disable-next-line no-restricted-globals -- the test is the sender outside of Koda
    const answer = await fetch(await url(), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'koda-signature': `t=${at},v1=${v1}`,
        'koda-delivery': id,
      },
      body,
    });
    return { status: answer.status, body: (await answer.json().catch(() => null)) as unknown };
  };
  await expect.poll(url, POLL).toMatch(/^http:\/\/(127\.0\.0\.1|localhost):\d+\/hooks\//);
  // An agent's own requests may not reach the listener.
  const port = Number(new URL(await url()).port);
  // The address is the configured one from the first moment, before anything listens there.
  await expect.poll(() => kodaPorts.list(), POLL).toContain(port);
  expect((await send('{}', 'd0', 'wrong')).status).toBe(401);
  expect(await send('{"n":41}', 'd1')).toMatchObject({ status: 202, body: { accepted: true } });
  await reaches(t, 'success');
  expect(JSON.stringify((await t.calls())[0])).toContain('41');
  await t.restart(true);
  expect(await send('{"n":41}', 'd1')).toEqual({ status: 200, body: { duplicate: true } });
  expect(rows(t)).toHaveLength(1);
  // Neither the body nor the secret is in an event.
  const events = JSON.stringify(t.db.prepare('select payload from events').pluck().all());
  expect(events).not.toContain('41}');
  expect(events).not.toContain(secret.secret);
});

it('L18 AC 28: an occurrence under the kill switch is skipped and nothing can be run by hand', async () => {
  const t = await desktop();
  const { agent } = await t.chat();
  await t.load([done]);
  const { value } = await t.client.automations.create(draft(agent.id));
  await t.client.guardrails.engageKillSwitch({});
  t.clock.advance(HOUR);
  expect(await reaches(t, 'skipped kill-switch')).toMatchObject({ run_id: null });
  await expect(t.client.automations.runNow({ id: value.id })).rejects.toMatchObject({
    code: 'guardrail.killed',
  });
});

it('L18 AC 52: suspending the machine sets its wake timer through the main process', async () => {
  const hostBridge = fakeHostBridge({ 'vault.anchorRead': () => ({ unsupported: true }) });
  const { core, clock, close } = openTestCore({}, undefined, { ports: { hostBridge } });
  onTestFinished(close);
  const client = createInProcessClient(core);
  const { agentId } = seedSession(core.db, testKernel().ids);
  await client.automations.create(draft(agentId));
  const wakes = () => hostBridge.calls.filter(({ method }) => method.startsWith('power.'));
  const suspend = () =>
    core.bus.emit('power.suspended', { at: new Date(clock.now()).toISOString() });
  suspend();
  expect(wakes()).toEqual([{ method: 'power.cancelWake', params: {} }]);
  await client.settings.set({ key: 'automations.wakeToRun', value: true });
  suspend();
  const next = clock.now() - (clock.now() % HOUR) + HOUR - 60_000;
  // The fake main process has no such timer and answers with an error, which harms nothing.
  expect(wakes().at(-1)).toEqual({
    method: 'power.scheduleWake',
    params: { at: new Date(next).toISOString() },
  });
  await vi.waitFor(async () =>
    expect(await client.automations.overview({})).toMatchObject({ wakeFailed: true }),
  );
});

it('L18 AC 16: a precheck runs in the workspace of the agent and can end a run before the model', async () => {
  // A real process, so the sandbox has to be the one of this system.
  const t = await desktop(undefined, process.platform);
  const { agent } = await t.chat();
  await t.load([done]);
  const { value } = await t.client.automations.create(draft(agent.id));
  const check = (code: string) =>
    t.client.automations.setPrecheck({ id: value.id, argv: [process.execPath, '-e', code] });
  await check('process.exit(1)');
  await t.client.automations.runNow({ id: value.id });
  await reaches(t, 'skipped precheck');
  expect(await t.calls()).toHaveLength(0);
  await check('process.exit(3)');
  await t.client.automations.runNow({ id: value.id });
  await reaches(t, 'failed {"code":"automation.precheck_failed"}', 1);
  await check(
    'console.log("fresh " + Object.keys(process.env).filter((k) => /KODA|TOKEN/.test(k)))',
  );
  await t.client.automations.runNow({ id: value.id });
  await reaches(t, 'success', 2);
});
