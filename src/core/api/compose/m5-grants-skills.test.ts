import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { requiredIntegrations } from './m5-grants';
import { upload } from './m4-fixture';
import { ask, done } from './m4-proposal-fixture';
import { account, github, grantDesktop } from './m5-grants-fixture';

const desktop = () => grantDesktop(() => startFakeProviderServer([...defaultRoutes]));

const guide = {
  name: 'grant-check',
  title: 'Grant check',
  description: 'Inspect the selected repository.',
  instructions: 'Review its latest change.',
  files: [],
  tools: ['github'],
};

it('L12 AC 3, L12 AC 4 and L16 AC 22: refresh cached skills and the prompt when grants or linked accounts change', async () => {
  const fixture = await desktop();
  const { t, agent } = fixture;
  const agentId = agent.id;
  const { skills } = t.client;
  const {
    value: { id },
  } = await skills.create({ form: { scope: 'agent', agentId, ...guide } });
  const state = async (granted: boolean, connected: boolean) => {
    const available = granted && connected;
    expect(fixture.policy.connected('github', agentId)).toBe(connected);
    expect(await t.client.skills.get({ id })).toMatchObject({
      available,
      missingTools: available ? [] : ['github'],
      required: [{ integrationId: 'github', granted, connected }],
    });
    expect(await t.client.skills.usage({ id })).toEqual({ agentIds: available ? [agentId] : [] });
  };
  await state(true, true);
  const {
    value: { id: dm },
  } = await t.client.conversations.create({ kind: 'dm', agentIds: [agentId] });
  const prompt = async () => {
    await ask(t, dm, [done]);
    return JSON.stringify((await t.calls()).at(-1)?.['prompt']);
  };
  expect(await prompt()).toContain('grant-check');
  t.db
    .prepare(
      `INSERT INTO integration_accounts
 (id,integration_id,external_id,name,handle,is_default,connected_at,auth_method)
 VALUES('acc_01JF0000000000000000000002','github','second','Second','second',0,0,'token')`,
    )
    .run();
  t.db
    .prepare('update integration_accounts set expires_at=? where id=?')
    .run(t.clock.now(), account);
  await state(true, false);
  expect(await prompt()).not.toContain('grant-check');
  t.db
    .prepare("update integration_accounts set expires_at=null,status='expired' where id=?")
    .run(account);
  await state(true, false);
  t.db.prepare("update integration_accounts set status='connected' where id=?").run(account);
  await state(true, true);
  await t.restart(false, { locked: true });
  await state(false, true);
  await t.unlock();
  await state(true, true);
  t.db.prepare("update integration_grants set access='write' where agent_id=?").run(agentId);
  await state(false, true);
});

it('L12 AC 4: no bootstrap policy, unknown integrations and an absent agent fail closed', async () => {
  const { policy, agent } = await desktop();
  const missing = { granted: false, connected: false };
  expect(requiredIntegrations()(agent.id, 'github')).toEqual(missing);
  expect(requiredIntegrations(policy)(agent.id, 'unknown-service')).toEqual(missing);
  expect(requiredIntegrations(policy)(undefined, 'github')).toEqual(missing);
});

it('L12 AC 4: revoking a grant while load_skill awaits approval blocks the instructions', async () => {
  const { t, agent, library } = await desktop();
  const agentId = agent.id;
  const { skills, guardrails, conversations, sessions, approvals, agents } = t.client;
  const text = 'Original signed-in account guide.';
  const file = await upload(t.client, 'guide.txt', Buffer.from(text));
  await skills.create({
    form: {
      scope: 'agent',
      agentId,
      ...guide,
      files: [{ name: file.name, sizeBytes: file.sizeBytes }],
    },
    files: [file],
  });
  const search = () =>
    library.search(agentId, 'grant').find((skill) => skill.name === guide.name)?.available;
  const read = () => library.readText(agentId, guide.name, file.name);
  expect(search()).toBe(true);
  expect(await read()).toBe(text);
  const {
    value: { id: conversationId },
  } = await conversations.create({ kind: 'dm', agentIds: [agentId] });
  await guardrails.createRule({
    rule: { agentId, toolName: 'load_skill', matcher: { kind: 'tool' }, effect: 'ask' },
  });
  await t.load([done]);
  const {
    value: { runId },
  } = await sessions.send({
    conversationId,
    text: '/grant-check latest PR',
    uploadIds: [],
    delivery: 'queue',
  });
  await t.waitForRun(runId, 'waiting_approval');
  const approval = (await approvals.list({ state: 'pending' })).items.find(
    (a) => a.runId === runId,
  );
  if (!approval) throw new Error('Expected pending skill approval');
  await agents.update({
    id: agentId,
    rev: agent.rev,
    patch: { tools: [{ ...github, access: 'off' }] },
  });
  expect(search()).toBe(false);
  await expect(read()).rejects.toMatchObject({ code: 'skill.not_available' });
  expect(() => library.load(agentId, guide.name)).toThrow(
    expect.objectContaining({ code: 'skill.not_available' }),
  );
  await approvals.answer({ approvalId: approval.id, answer: 'allow-once' });
  await t.waitForRun(runId, 'failed');
  expect(t.db.prepare('select error_code from tool_calls where run_id=?').pluck().get(runId)).toBe(
    'skill.not_available',
  );
  expect(await t.calls()).toHaveLength(0);
});
