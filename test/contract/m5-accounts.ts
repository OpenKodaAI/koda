import { expect } from 'vitest';
import type { ContractBackend } from './transport';
import { first, refusal } from './m5-servers';

const suffix = '01JM0CK00000000000000000ZZ';
export async function accountCases({ client: { integrations: api, agents } }: ContractBackend) {
  const id = 'github',
    accountId = 'acc_' + suffix,
    account = { id, accountId };
  expect((await api.list({})).some((row) => row.id === id)).toBe(true);
  expect((await api.get({ id })).accounts).toEqual([]);
  expect((await api.connectMethods({ id, mode: { kind: 'new' } })).length).toBeGreaterThan(0);
  const datadog = await api.connectMethods({ id: 'datadog', mode: { kind: 'new' } });
  expect(datadog.map((m) => m.fields?.map((field) => field.name))).toEqual([
    [],
    ['token'],
    ['token', 'applicationKey'],
  ]);
  // Neither the mock nor a headless Core has a desktop, so nothing is taken (L16 §5.1.1).
  const copied = { id, method: 'token' } as const;
  expect((await api.takeCopied({ ...copied, begin: true })).value).toEqual({ found: null });
  expect((await api.takeCopied(copied)).value).toEqual({ found: null });
  expect((await api.listActivity({ integrationId: id })).items).toEqual([]);
  const refused = await api.startConnect({
    id,
    mode: { kind: 'new' },
    method: 'connection-string',
  });
  const frames = [];
  for await (const frame of await api.connectFlow(refused.value)) frames.push(frame);
  expect(frames).toContainEqual(
    expect.objectContaining({
      type: 'items',
      items: expect.arrayContaining([
        expect.objectContaining({
          state: 'failed',
          error: expect.objectContaining({ code: 'integrations.method_unavailable' }),
        }),
      ]),
    }),
  );
  expect(frames.at(-1)).toEqual({ type: 'end', reason: 'completed' });
  await api.cancelConnect(refused.value);
  const flowId = 'missing-flow';
  await refusal(api.cancelConnect({ flowId }), 'rpc.invalid_input');
  await refusal(api.nameAccount({ flowId, name: 'Unknown', handle: '' }), 'rpc.invalid_input');
  await refusal(first(api.connectFlow({ flowId })), 'rpc.invalid_input');
  await refusal(api.setDefaultAccount(account), 'integrations.account_not_found');
  await refusal(
    api.setAccountAgents({ ...account, agentIds: [] }),
    'integrations.account_not_found',
  );
  const [agent] = (await agents.list({})).items;
  if (!agent) throw new Error('Expected starter agent');
  const access = await api.setAgentAccess({ id, agentId: agent.id, access: 'off', askFirst: true });
  expect(access.value.agentIds).toEqual([]);
  const scopeId = 'repo:read';
  const scoped = await api.setScopeEnabled({ id, scopeId, enabled: false });
  expect(scoped.value.scopes.find((s) => s.id === scopeId)?.granted).toBe(false);
  expect((await api.disconnectAll({ id })).value.accounts).toEqual([]);
  await refusal(
    api.setAgentAccess({ id: 'missing', agentId: agent.id, access: 'read', askFirst: true }),
    'integrations.not_found',
  );
  await refusal(
    api.setScopeEnabled({ id, scopeId: 'missing', enabled: true }),
    'integrations.scope_missing',
  );
  await refusal(
    api.setAllowOnHosts({ ...account, allow: false }),
    'integrations.account_not_found',
  );
  await refusal(
    api.setApiCredential({ ...account, secretFormId: null }),
    'integrations.account_not_found',
  );
  await refusal(
    api.authorizeHost({ ...account, hostId: 'hst_' + suffix }),
    'integrations.account_not_found',
  );
  await refusal(
    api.revokeHostGrant({ ...account, grantId: 'ihg_' + suffix }),
    'integrations.account_not_found',
  );
  await refusal(
    api.confirmHostGrantRevoked({ grantId: 'ihg_' + suffix }),
    'integrations.host_grant_not_found',
  );
  await refusal(
    api.act({ messageId: 'msg_' + suffix, block: 0, ref: '1', action: 'reply', text: 'Hi' }),
    'message.not_found',
  );
  await refusal(api.checkAccount(account), 'integrations.account_not_found');
  await refusal(api.disconnectAccount(account), 'integrations.account_not_found');
  await refusal(api.disconnectAll({ id: 'missing' }), 'integrations.not_found');
}

export async function mockAccount({
  client: { integrations: api, secrets, agents },
}: ContractBackend) {
  const id = 'linear';
  async function start() {
    const {
      value: { requestId },
    } = await secrets.createForm({
      purposeKey: 'integrations.connect',
      target: { kind: 'integration-connect', id },
      fields: [
        { name: 'token', label: 'Token', kind: 'secret', required: true, secretKind: 'api-key' },
      ],
    });
    await secrets.submitRequested({ requestId, value: 'fixture-only' });
    return (
      await api.startConnect({
        id,
        mode: { kind: 'new' },
        method: 'token',
        input: { secretFormId: requestId },
      })
    ).value;
  }
  await api.cancelConnect(await start());
  const flow = await start();
  expect(await first(api.connectFlow(flow))).toMatchObject({ type: 'items' });
  await api.nameAccount({ ...flow, name: 'Team', handle: '@team' });
  const [row] = (await api.get({ id })).accounts;
  const [agent] = (await agents.list({})).items;
  if (!row || !agent) throw new Error('Missing connection');
  const account = { id, accountId: row.id };
  await api.setDefaultAccount(account);
  const grant = { id, agentId: agent.id, askFirst: true };
  expect(
    (await api.setAgentAccess({ ...grant, access: 'read' })).value.accounts[0]?.agentIds,
  ).toEqual([agent.id]);
  await api.setAccountAgents({ ...account, agentIds: [agent.id] });
  expect((await api.setAgentAccess({ ...grant, access: 'off' })).value.agentIds).toEqual([]);
  const [scope] = (await api.get({ id })).scopes;
  if (!scope) throw new Error('Missing scope');
  await api.setScopeEnabled({ id, scopeId: scope.id, enabled: false });
  const decision = (await api.setAllowOnHosts({ ...account, allow: true })).value;
  if (!('challenge' in decision)) throw new Error('Expected confirmation');
  await api.setAllowOnHosts({ ...account, allow: true, challenge: decision.challenge });
  await api.setApiCredential({ ...account, secretFormId: null });
  expect((await api.checkAccount(account)).value.allowOnHosts).toBe(true);
  await api.disconnectAccount(account);
  expect((await api.disconnectAll({ id })).value.accounts).toEqual([]);
}
