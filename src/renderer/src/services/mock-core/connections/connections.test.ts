import { afterEach, expect, it } from 'vitest';
import { createMockCore, fixtureId, mockUlid } from '..';
import { installCrypto } from '../context/test-files';
import type { SecureFormTarget } from '@koda/contracts/entities/vault';
installCrypto();

function fixture() {
  const core = createMockCore({ params: new URLSearchParams('live=off') });
  afterDispose.add(core.dispose);
  return core;
}
const afterDispose = new Set<() => void>();
afterEach(() => {
  for (const dispose of afterDispose) dispose();
  afterDispose.clear();
});
async function form(
  core: ReturnType<typeof fixture>,
  target: SecureFormTarget,
  purposeKey = 'integrations.connect',
  name = target.kind === 'mcp' ? 'value' : 'token',
  value = 'private-fixture-input',
) {
  const { secrets } = core.client;
  const {
    value: { requestId },
  } = await secrets.createForm({
    target,
    purposeKey,
    fields: [{ name, label: 'Field', secretKind: 'api-key', kind: 'secret', required: true }],
  });
  await secrets.submitRequested({ requestId, value });
  return requestId;
}
const draft = {
  name: 'fixture',
  transport: 'stdio',
  launch: { kind: 'binary', command: 'fixture' },
  scope: { kind: 'workspace' },
} as const;
it('L15 AC 4 preserves consent on env rotation, clears it on argument changes and never returns private fields', async () => {
  const core = fixture(),
    { mcp } = core.client;
  const secretFormId = await form(core, { kind: 'mcp' }, 'mcp.env');
  const input = { ...draft, env: [{ key: 'VALUE', secretFormId }] };
  const { value } = await mcp.testDraft({ draft: input });
  if (!('needsConsent' in value)) throw new Error('Missing consent');
  expect(
    (await mcp.testDraft({ draft: input, confirmedHash: value.configHash })).value,
  ).toMatchObject({ ok: true });
  await expect(core.connect().mcp.createServer(input)).rejects.toMatchObject({
    code: 'secure_form.not_found',
  });
  const {
    value: { id, configHash },
  } = await mcp.createServer(input);
  await mcp.consent({ id, configHash });
  const replacement = await form(core, { kind: 'mcp', id }, 'mcp.env');
  const updated = await mcp.updateServer({
    id,
    patch: { env: [{ key: 'VALUE', secretFormId: replacement }] },
  });
  expect(updated.value.configHash).toEqual(configHash);
  expect(updated.value.attention).toBeUndefined();
  expect(JSON.stringify(await mcp.getServer({ id }))).not.toMatch(/private-fixture|sfm_/);
  await expect(
    mcp.updateServer({ id, patch: { env: [{ key: 'VALUE', secretFormId: replacement }] } }),
  ).rejects.toMatchObject({ code: 'secure_form.answered' });
  await mcp.updateServer({ id, patch: { args: ['changed'] } });
  await expect(mcp.start({ id })).rejects.toMatchObject({ code: 'mcp.consent_required' });
});
it('L15 AC 22 rejects an invalidated or foreign lease and closes a cancelled log subscription', async () => {
  const core = fixture(),
    { mcp, streams } = core.client;
  const {
    value: { id, configHash },
  } = await mcp.createServer(draft);
  await mcp.consent({ id, configHash });
  const {
    value: { toolsHash },
  } = await mcp.previewTools({ id });
  const input = { id, toolsHash, enabled: true };
  await expect(core.connect().mcp.setEnabled(input)).rejects.toMatchObject({
    code: 'mcp.hash_stale',
  });
  await mcp.stop({ id });
  await expect(mcp.setEnabled(input)).rejects.toMatchObject({ code: 'mcp.hash_stale' });
  const streamId = 'log-reader';
  const stream = await mcp.logs({ serverId: id, streamId });
  const reader = stream[Symbol.asyncIterator]();
  expect((await reader.next()).value).toMatchObject({ type: 'items' });
  await core.connect().streams.cancel({ streamId });
  expect(core.feed.activeStreams).toBe(1);
  const pending = reader.next();
  await streams.cancel({ streamId });
  expect((await pending).done).toBe(true);
  expect(core.feed.activeStreams).toBe(0);
});
it('L16 AC 39: PostgreSQL stays local and supports disabling host access', async () => {
  const core = fixture(),
    { integrations: api } = core.client;
  const id = 'postgres';
  const secretFormId = await form(
    core,
    { kind: 'integration-connect', id },
    'integrations.connect',
    'connectionString',
    'postgresql://sample@db.test/catalogue',
  );
  const { value } = await api.startConnect({
    id,
    method: 'connection-string',
    mode: { kind: 'new' },
    input: { secretFormId },
  });
  for await (const frame of await api.connectFlow(value))
    if (frame.type === 'items')
      for (const event of frame.items)
        if (event.state === 'failed') throw new Error(event.error.code);
  const row = (await api.get({ id })).accounts[0];
  if (!row) throw new Error('Expected connected account');
  const key = { id, accountId: row.id };
  const refused = { code: 'integrations.host_grant_unsupported' };
  await expect(api.setAllowOnHosts({ ...key, allow: true })).rejects.toMatchObject(refused);
  await expect(
    api.authorizeHost({ ...key, hostId: 'hst_' + '0'.repeat(26) }),
  ).rejects.toMatchObject(refused);
  await api.setAllowOnHosts({ ...key, allow: false });
  expect((await api.get({ id })).accounts[0]?.allowOnHosts).toBe(false);
});
it('L16 AC 39 binds confirmation to the account, client and first use', async () => {
  const core = fixture(),
    { integrations: api } = core.client;
  const input = { id: 'github', accountId: fixtureId('acc', 'gh-acme'), allow: true };
  const { value } = await api.setAllowOnHosts(input);
  if (!('challenge' in value)) throw new Error('No challenge');
  expect(value.message.key).toBe('integrations.host_token_risk');
  const confirmed = { ...input, challenge: value.challenge };
  await expect(core.connect().integrations.setAllowOnHosts(confirmed)).rejects.toMatchObject({
    code: 'rpc.forbidden',
  });
  expect((await api.get({ id: 'github' })).accounts[0]?.allowOnHosts).toBe(false);
  await api.setAllowOnHosts(confirmed);
  await expect(api.setAllowOnHosts(confirmed)).rejects.toMatchObject({ code: 'rpc.forbidden' });
});
it('L16 AC 38 cancels superseded probes and refuses an eleventh account', async () => {
  const core = fixture(),
    { integrations: api } = core.client;
  const id = 'linear';
  async function begin() {
    const secretFormId = await form(core, { kind: 'integration-connect', id });
    return (
      await api.startConnect({
        id,
        mode: { kind: 'add' },
        method: 'token',
        input: { secretFormId },
      })
    ).value;
  }
  await api.disconnectAll({ id });
  const first = await begin();
  for (let i = 0; i < 10; i++)
    await api.nameAccount({ ...(await begin()), name: 'Name ' + i, handle: 'account' + i });
  const frames = [];
  for await (const frame of await api.connectFlow(first)) frames.push(frame);
  expect(frames).toContainEqual(
    expect.objectContaining({
      type: 'items',
      items: expect.arrayContaining([{ state: 'cancelled' }]),
    }),
  );
  const rejected = await begin();
  const terminal = [];
  for await (const frame of await api.connectFlow(rejected)) terminal.push(frame);
  expect(terminal).toContainEqual(
    expect.objectContaining({
      type: 'items',
      items: expect.arrayContaining([
        expect.objectContaining({
          state: 'failed',
          error: expect.objectContaining({ code: 'integrations.limit_reached' }),
        }),
      ]),
    }),
  );
  expect((await api.get({ id })).accounts).toHaveLength(10);
});
it('L30 AC 2 scopes subscription and command identity to one Core and rejects conflicting replay keys', async () => {
  const core = fixture(),
    { integrations: api } = core.client;
  const action = {
    id: 'github',
    accountId: fixtureId('acc', 'gh-acme'),
    idempotencyKey: mockUlid(47),
  };
  const first = await api.disconnectAccount(action);
  expect(await api.disconnectAccount(action)).toEqual(first);
  await expect(
    api.disconnectAccount({ ...action, accountId: fixtureId('acc', 'gh-maya') }),
  ).rejects.toMatchObject({ code: 'idempotency.conflict' });
  expect((await fixture().client.integrations.get({ id: 'github' })).accounts).toHaveLength(2);
});

it('L16 AC 29 only accepts a one-field API token form bound to this account and client', async () => {
  const core = fixture(),
    api = core.client.integrations;
  const id = 'linear',
    accountId = fixtureId('acc', 'li-acme');
  const purpose = 'integrations.apiCredential',
    target = { kind: 'integration-connect' as const, id: accountId };
  const set = async (secretFormId: string) => api.setApiCredential({ id, accountId, secretFormId });
  await expect(set(await form(core, target, purpose, 'wrong'))).rejects.toMatchObject({
    code: 'integrations.api_credential_invalid',
  });
  await expect(set(await form(core, { ...target, id }, purpose))).rejects.toMatchObject({
    code: 'secure_form.not_found',
  });
  const secretFormId = await form(core, target, purpose);
  await expect(
    core.connect().integrations.setApiCredential({ id, accountId, secretFormId }),
  ).rejects.toMatchObject({ code: 'secure_form.not_found' });
  const receipt = await set(secretFormId);
  expect(receipt.value.apiScopes.length).toBeGreaterThan(0);
  await expect(set(secretFormId)).rejects.toMatchObject({ code: 'secure_form.answered' });
  expect(JSON.stringify(await api.get({ id }))).not.toMatch(/private-fixture|sfm_/);
});

it('L15 AC 37 refuses unmarked private arguments and masks explicit private positions across edits', async () => {
  const core = fixture(),
    api = core.client.mcp;
  await expect(
    api.createServer({ ...draft, args: ['--token', 'private-fixture-input', 'tail'] }),
  ).rejects.toMatchObject({ code: 'mcp.invalid_config' });
  const secretFormId = await form(core, { kind: 'mcp' }, 'integrations.mcpManage.secret');
  const {
    value: { id },
  } = await api.createServer({ ...draft, args: ['--token', { secret: true, secretFormId }] });
  await api.updateServer({ id, patch: { args: ['--token', { secret: true }] } });
  const row = await api.getServer({ id });
  expect(row.config.args).toEqual(['--token', '•••']);
  expect(row.config.secretArgs).toEqual([1]);
  expect(JSON.stringify(row)).not.toMatch(/private-fixture|sfm_/);
});

it('L16 AC 8 updates the agent and retires the grant on removing its last membership', async () => {
  const core = fixture(),
    { integrations, agents } = core.client;
  const id = 'github',
    agentId = fixtureId('agt', 'rune');
  const { accounts } = await integrations.get({ id });
  for (const row of accounts)
    await integrations.setAccountAgents({
      id,
      accountId: row.id,
      agentIds: row.agentIds.filter((v) => v !== agentId),
    });
  expect(
    (await agents.get({ id: agentId })).tools.find((row) => row.integrationId === id)?.access,
  ).toBe('off');
  expect(
    (await integrations.get({ id })).grants.find((row) => row.agentId === agentId)?.access,
  ).toBe('off');
});

it('L16 AC 1 accepts the two-field Datadog form without confusing its other token method', async () => {
  const { client } = fixture();
  const id = 'datadog';
  const methods = await client.integrations.connectMethods({ id, mode: { kind: 'new' } });
  expect(methods.map((m) => m.fields?.map((f) => f.name))).toEqual([
    [],
    ['token'],
    ['token', 'applicationKey'],
  ]);
  const {
    value: { requestId },
  } = await client.secrets.createForm({
    purposeKey: 'integrations.connect',
    target: { kind: 'integration-connect', id },
    fields: ['token', 'applicationKey'].map((name) => ({
      name,
      label: name,
      required: true,
      kind: 'secret' as const,
      secretKind: 'api-key' as const,
    })),
  });
  await client.secrets.submitRequested({
    requestId,
    values: { token: 'fixture', applicationKey: 'fixture' },
  });
  const { value } = await client.integrations.startConnect({
    id,
    mode: { kind: 'new' },
    method: 'token',
    input: { secretFormId: requestId },
  });
  const stream = await client.integrations.connectFlow(value);
  const first = await stream[Symbol.asyncIterator]().next();
  expect(first.value).toMatchObject({
    type: 'items',
    items: [{ state: 'probing-identity' }, { state: 'needs-name' }],
  });
  await client.integrations.cancelConnect(value);
});
