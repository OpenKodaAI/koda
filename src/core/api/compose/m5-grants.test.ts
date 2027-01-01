import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { account, device, github, grantDesktop } from './m5-grants-fixture';

const desktop = () => grantDesktop(() => startFakeProviderServer([...defaultRoutes]));

it('L10 AC 4, L10 AC 6, L10 AC 23, L10 AC 24 and L16 AC 8 keep signed edits, account links and agent budgets consistent', async () => {
  const { t, agent } = await desktop();
  const { agents, guardrails } = t.client;
  expect(agent.tools).toEqual([github]);
  const { id, rev } = agent;
  const linked = (agentId: string) =>
    t.db
      .prepare('select account_id from integration_account_agents where agent_id=?')
      .pluck()
      .all(agentId);
  expect(linked(id)).toEqual([account]);
  const write = { ...github, access: 'write' as const, requiresApproval: false };
  const edit = { id, rev, patch: { tools: [write] } };
  await expect(t.device(device).agents.update(edit)).rejects.toMatchObject({
    code: 'rpc.forbidden',
  });
  const { value: updated } = await agents.update({
    ...edit,
    patch: { ...edit.patch, permissions: { mode: 'auto-edit' } },
  });
  expect(updated.tools).toEqual([write]);
  await expect(agents.update(edit)).rejects.toMatchObject({ code: 'db.conflict' });
  await guardrails.setBudget({ scope: 'agent-day', agentId: id, limitMicroUsd: 10_000_000 });
  const { value: copy } = await agents.duplicate({ id });
  expect(linked(copy.id)).toEqual([account]);
  expect(
    t.db.prepare('select limit_micro_usd from budgets where agent_id=?').pluck().get(copy.id),
  ).toBe(10_000_000);
  await agents.update({ id, rev: updated.rev, patch: { tools: [{ ...github, access: 'off' }] } });
  expect(linked(id)).toEqual([]);
  await t.restart();
  expect((await t.client.agents.get({ id: copy.id })).tools).toEqual([write]);
  expect((await t.client.agents.get({ id })).tools).toEqual([{ ...github, access: 'off' }]);
  expect((await t.client.guardrails.state({})).integrity.resets).toEqual([]);
});

it('L10 AC 19, L10 AC 20: transferable requests never restore permissions, links or budgets', async () => {
  const { t, agent } = await desktop();
  const { agents, guardrails } = t.client;
  const { id, rev } = agent;
  const requested = { ...github, access: 'write' as const, requiresApproval: false };
  await agents.update({
    id,
    rev,
    patch: {
      tools: [requested],
      permissions: { mode: 'full-access', canPublish: true, externalKnowledge: true },
    },
  });
  await guardrails.setBudget({ scope: 'agent-day', agentId: id, limitMicroUsd: 10_000_000 });
  t.dialogs.save = join(t.home, 'agent');
  const {
    value: { path },
  } = await agents.export({ id, include: { memory: false, knowledgeFiles: false } });
  const raw = readFileSync(join(path, 'agent.json'), 'utf8');
  expect(raw).not.toContain(account);
  expect(raw).not.toContain(id);
  const { value: review } = await agents.importStage({ grant: await t.grant(path, 'directory') });
  expect(review.tools).toEqual([requested]);
  const { value: copy } = await agents.importCommit({
    importId: review.importId,
    name: 'Imported',
    acceptSkills: [],
    trustScripts: [],
    acceptMemory: 'none',
    pinMemory: [],
  });
  const check = async () => {
    expect(await t.client.agents.get({ id: copy.id })).toMatchObject({
      tools: [],
      permissions: { mode: 'ask', canPublish: false, externalKnowledge: false },
    });
    for (const table of ['integration_grants', 'integration_account_agents', 'budgets'])
      expect(
        t.db.prepare('select 1 from ' + table + ' where agent_id=?').get(copy.id),
      ).toBeUndefined();
  };
  await check();
  await t.restart();
  await check();
  expect((await t.client.agents.get({ id })).tools).toEqual([requested]);
});

it('L10 AC 9 and L16 §5: recovery retires grants, clears links and refreshes integration views', async () => {
  const { t, agent } = await desktop();
  const { id, name } = agent;
  const before = t.db.prepare('select max(change_seq) from change_feed').pluck().get();
  t.db.exec(`create temp trigger fail_tombstone before insert on agent_tombstones
 begin select raise(abort, 'interrupted delete'); end`);
  await expect(t.client.agents.delete({ id, confirmName: name })).rejects.toThrow();
  expect(t.db.prepare('select state from agents where id=?').pluck().get(id)).toBe('deleting');
  expect(
    t.db.prepare('select access from integration_grants where agent_id=?').pluck().get(id),
  ).toBe('read');
  await t.restart(true);
  await expect
    .poll(() => t.db.prepare('select name from agent_tombstones where id=?').pluck().get(id))
    .toBe(name);
  for (const table of ['integration_grants', 'integration_account_agents'])
    expect(t.db.prepare('select 1 from ' + table + ' where agent_id=?').get(id)).toBeUndefined();
  expect(
    t.db
      .prepare(
        "select topic from change_feed where change_seq>? and (topic='tools' or (topic='integrations' and entity_id='github'))",
      )
      .pluck()
      .all(before),
  ).toEqual(expect.arrayContaining(['integrations', 'tools']));
  expect((await t.client.guardrails.state({})).integrity.resets).toEqual([]);
});

it('L10 AC 6 and L09 AC 43: a failed budget write leaves no duplicate grant or membership', async () => {
  const {
    t,
    agent: { id },
  } = await desktop();
  await t.client.guardrails.setBudget({
    scope: 'agent-day',
    agentId: id,
    limitMicroUsd: 1_000_000,
  });
  t.db.exec(`create temp trigger fail_budget before insert on budgets
 begin select raise(abort, 'interrupted budget copy'); end`);
  await expect(t.client.agents.duplicate({ id })).rejects.toThrow();
  for (const table of ['integration_grants', 'integration_account_agents', 'budgets'])
    expect(
      t.db
        .prepare('select agent_id from ' + table + ' where agent_id is not null')
        .pluck()
        .all(),
    ).toEqual([id]);
  t.db.exec('drop trigger fail_budget');
  const { value: copy } = await t.client.agents.duplicate({ id });
  expect(copy.tools).toEqual([github]);
  await t.restart();
  expect((await t.client.guardrails.state({})).integrity.resets).toEqual([]);
});

it('L10 AC 30 and L16 AC 22: a locked duplicate never acquires the original grant on unlock', async () => {
  const {
    t,
    agent: { id },
  } = await desktop();
  await t.restart(false, { locked: true });
  const { agents } = t.client;
  const source = await agents.get({ id });
  expect(source.tools).toEqual([{ ...github, access: 'off' }]);
  await expect(
    agents.update({ id, rev: source.rev, patch: { tools: [{ ...github, access: 'write' }] } }),
  ).rejects.toMatchObject({ code: 'vault.locked' });
  const { value: copy } = await agents.duplicate({ id });
  expect(copy.tools).toEqual([]);
  await t.unlock();
  expect((await agents.get({ id: copy.id })).tools).toEqual([]);
  expect((await agents.get({ id })).tools).toEqual([github]);
  expect(t.db.prepare('select agent_id from integration_account_agents').pluck().all()).toEqual([
    id,
  ]);
});
