import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture } from './m4-fixture';
import { expect, it, vi } from 'vitest';
import { SECURE_FORM_TTL_MS } from '@koda/contracts/entities/vault';
import type { Id } from '@koda/contracts/ids';
import { makeCanary } from '../../../../test/canaries';
import { accessFixture, env } from './m6-native-access-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

async function waitForForm() {
  const h = await accessFixture('vercel', desktop);
  const { t, agent, account } = h;
  const supplied = h.k.ids.next('sfm');
  const { runId, approve } = await h.start({ ...env, formId: supplied });
  expect(t.db.prepare('select id from secure_forms where run_id=?').get(runId)).toBeUndefined();
  await approve();
  await t.waitForRun(runId, 'waiting_input');
  const form = t.db
    .prepare<[string], { id: Id<'sfm'> }>(
      `select id from secure_forms where run_id=? and state='pending'`,
    )
    .get(runId);
  if (!form) throw new Error('missing form');
  expect(form.id).not.toBe(supplied);
  const block = t.db
    .prepare(
      `select j.value from messages m,json_each(m.blocks) j
    where m.run_id=? and j.value->>'type'='form' and j.value->>'id'=?`,
    )
    .pluck()
    .get(runId, form.id);
  expect(typeof block).toBe('string');
  for (const label of [
    agent.id,
    account,
    runId,
    env.teamId,
    env.projectId,
    env.key,
    env.target,
    'https://api.vercel.com',
  ])
    expect(block).toContain(label);
  const submit = (value: string) =>
    t.client.secrets.submitRequested({ requestId: form.id, values: { value } });
  return { ...h, runId, form, submit };
}

it('L03 AC 8, L08 AC 25, L16 AC 27: delivers one new environment answer after approval and leaves no reusable copy', async () => {
  const h = await waitForForm();
  const { t, runId, submit, current, access, context, declared, writes } = h;
  expect(declared).toEqual(expect.arrayContaining(['write', 'send']));
  const { invocation, attached } = current();
  expect(() =>
    access({ ...invocation, call: { ...invocation.call, stepId: h.k.ids.next('stp') } })(context),
  ).toThrow();
  await expect(
    h.native.execute(attached, 'set_env', { ...invocation.args, key: 'OTHER' }),
  ).rejects.toBeDefined();
  for (const change of [
    { target: 'production' },
    { teamId: 'other' },
    { projectId: 'other' },
    { formId: h.form.id },
  ]) {
    await expect(
      h.native.execute(attached, 'set_env', { ...invocation.args, ...change }),
    ).rejects.toBeDefined();
  }
  t.clock.advance(40_000);
  const before = t.db.prepare('select count(*) from secrets').pluck().get();
  const value = makeCanary();
  expect((await submit(value)).value).toEqual({ ok: true, refs: {} });
  await t.waitForRun(runId);
  expect(h.error()).toBeUndefined();
  expect(writes).toHaveLength(1);
  const sent = (await writes[0]?.json()) as Record<string, unknown>;
  expect(sent.value === value).toBe(true);
  expect(sent.key).toBe(env.key);
  expect(sent.target).toEqual([env.target]);
  expect(t.db.prepare('select count(*) from secrets').pluck().get()).toBe(before);
  for (const table of [
    'secure_forms',
    'messages',
    'session_events',
    'tool_calls',
    'integration_activity',
  ]) {
    const rows = t.db.prepare('select * from ' + table).all();
    expect(JSON.stringify(rows).includes(value)).toBe(false);
  }
  const result = t.db
    .prepare('select result_preview from tool_calls where run_id=?')
    .pluck()
    .get(runId);
  expect(result).toContain(env.key);
  expect(() => attached.guard?.()).toThrow();
  expect(writes).toHaveLength(1);
});

it.each(['cancel', 'expire', 'revoke', 'account', 'grant', 'membership'] as const)(
  'L09 AC 27 / L16 AC 27: %s while waiting prevents delivery and releases the run',
  async (reason) => {
    const { t, runId, form, source, revoke, writes, account, agent } = await waitForForm();
    if (reason === 'cancel') await t.client.secrets.cancelRequested({ requestId: form.id });
    if (reason === 'expire') t.clock.advance(SECURE_FORM_TTL_MS);
    if (reason === 'revoke') revoke();
    if (reason === 'account') source.abort();
    if (reason === 'grant')
      await t.client.integrations.setAgentAccess({
        id: 'vercel',
        agentId: agent.id,
        access: 'off',
        askFirst: true,
      });
    if (reason === 'membership')
      await t.client.integrations.setAccountAgents({
        id: 'vercel',
        accountId: account,
        agentIds: [],
      });
    await t.waitForRun(runId);
    expect(writes).toHaveLength(0);
    expect(t.db.prepare('select state from secure_forms where id=?').pluck().get(form.id)).not.toBe(
      'pending',
    );
  },
);

it.each(['step', 'card', 'changed', 'taint'] as const)(
  'L03 AC 8, L16 AC 27: revalidate the %s at submission',
  async (reason) => {
    const { t, runId, form, source, submit, m3, writes, account } = await waitForForm();
    if (reason === 'step')
      t.db.prepare('update tool_calls set args_digest=? where run_id=?').run('1'.repeat(64), runId);
    if (reason === 'card')
      t.db
        .prepare('update messages set blocks=replace(blocks,?,?) where run_id=?')
        .run(env.key, 'SUBSTITUTED', runId);
    if (reason === 'changed')
      t.db
        .prepare('update integration_accounts set connected_at=connected_at+1 where id=?')
        .run(account);
    if (reason === 'taint')
      vi.spyOn(m3.guardrails.policy.taint, 'state').mockReturnValue('tainted');
    await expect(submit(makeCanary())).rejects.toBeDefined();
    source.abort();
    await t.waitForRun(runId);
    expect(writes).toHaveLength(0);
    expect(t.db.prepare('select state from secure_forms where id=?').pluck().get(form.id)).not.toBe(
      'pending',
    );
  },
);

it('L03 AC 8, L16 AC 27: an origin mismatch cannot open the deployment form', async () => {
  const h = await accessFixture('vercel', desktop);
  const { native, t, writes } = h;
  const execute = native.execute;
  vi.spyOn(native, 'execute').mockImplementation((context, name, args) => {
    const ask = context.environmentValue;
    if (!ask) throw new Error('missing deployment writer');
    return execute(
      {
        ...context,
        environmentValue: (input) => ask({ ...input, origin: 'https://different.example' }),
      },
      name,
      args,
    );
  });
  const { runId, approve } = await h.start(env);
  await approve();
  await t.waitForRun(runId);
  expect(h.error()).toBe('guardrail.denied');
  expect(writes).toHaveLength(0);
  expect(t.db.prepare('select id from secure_forms where run_id=?').get(runId)).toBeUndefined();
});
