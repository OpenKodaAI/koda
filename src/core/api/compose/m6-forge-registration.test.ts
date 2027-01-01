import { expect, it, onTestFinished, vi } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { localCheckout } from './m6-checkout-fixture';
import * as guards from './guardrails';
import { desktopFixture } from './m4-fixture';
import { ask, done } from './m4-proposal-fixture';
import { account } from './m5-grants-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

it('L08 AC 41, L08 AC 42: consult signed membership on each assembled forge tool lookup', async () => {
  const observed = vi.spyOn(guards, 'buildGuardrails');
  onTestFinished(() => {
    observed.mockRestore();
  });
  const t = await desktop();
  const { integrations, tools } = t.client;
  const definitions = (await tools.list({ origin: 'native', limit: 100 })).items.filter(
    (t) => t.group === 'forge',
  );
  expect(definitions).toHaveLength(18);
  const policy = observed.mock.results.at(-1)?.value;
  const lookup = observed.mock.calls.at(-1)?.[1].tools;
  if (!policy || !lookup) throw new Error('Missing assembled policy');
  for (const definition of definitions)
    expect(lookup.lookup(definition.name)?.integration).toBeTypeOf('function');
  const { worktreeId } = await localCheckout(t, 'sha256', async ({ git }) => {
    await git('remote', 'add', 'origin', 'https://github.com/example/project.git');
  });
  const { agent } = await t.chat();
  const agentId = agent.id;
  const { value: conversation } = await t.client.conversations.create({
    kind: 'session',
    agentIds: [agentId],
    worktreeId,
  });
  const runId = await ask(t, conversation.id, [done]);
  const session = t.db.prepare('select session_id from runs where id=?').pluck().get(runId);
  if (typeof session !== 'string') throw new Error('Missing local session');
  const current = policy.runs.forSession(session);
  if (!current) throw new Error('Missing local run policy');
  const decision = (name: string) => lookup.lookup(name)?.integration?.({}, current);
  expect(decision('pr_list')).toBeNull();
  t.db
    .prepare(
      "insert into integration_accounts(id,integration_id,external_id,name,handle,is_default,connected_at,auth_method) values(?,'github','first','First','first',1,0,'token')",
    )
    .run(account);
  const id = 'github';
  await integrations.setAgentAccess({ id, agentId, access: 'read', askFirst: true });
  await integrations.setAccountAgents({ id, accountId: account, agentIds: [agentId] });
  expect(decision('pr_list')).toMatchObject({
    grant: { agentId, access: 'read' },
    classes: ['read', 'network'],
  });
  expect(decision('pr_merge')).toBeNull();
  await integrations.setScopeEnabled({ id, scopeId: 'pr:merge', enabled: true });
  await integrations.setAgentAccess({ id, agentId, access: 'write', askFirst: true });
  expect(decision('pr_merge')).toMatchObject({
    grant: { agentId, access: 'write', askFirst: true },
  });
  await integrations.setAccountAgents({ id, accountId: account, agentIds: [] });
  expect(decision('pr_list')).toBeNull();
  expect(decision('pr_merge')).toBeNull();
});
