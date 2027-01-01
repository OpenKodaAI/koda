import { realpath } from 'node:fs/promises';
import * as launch from '../../mcp';
import { expect, it, vi, onTestFinished } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture, POLL } from './m4-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));
const remote = { transport: 'http', url: 'https://example.test/mcp' } as const;
const workspace = { kind: 'workspace' } as const;

async function setup() {
  const hook = vi.spyOn(launch, 'createMcpLauncher');
  onTestFinished(() => hook.mockRestore());
  const t = await desktop();
  const { agent } = await t.chat();
  const { mcp } = t.client;
  const scope = { kind: 'agent', id: agent.id } as const;
  const { value: other } = await mcp.createServer({ ...remote, scope: workspace, name: 'shared' });
  const {
    value: { requestId },
  } = await t.client.secrets.createForm({
    target: { kind: 'mcp' },
    purposeKey: 'mcp.consent.missing_value',
    fields: [
      { name: 'value', label: 'MCP', kind: 'secret', required: true, secretKind: 'generic' },
    ],
  });
  await t.client.secrets.submitRequested({ requestId, value: 'synthetic-ownership' });
  const { value: owned } = await mcp.createServer({
    scope,
    name: 'private',
    transport: 'stdio',
    launch: { kind: 'binary', command: process.execPath },
    args: [await realpath('test/fixtures/mcp-launch/s8-server.mjs')],
    cwd: t.home,
    env: [{ key: 'FIXTURE_KEY', secretFormId: requestId }],
  });
  await mcp.consent({ id: owned.id, configHash: owned.configHash });
  const count = () =>
    t.db
      .prepare("SELECT count(*) FROM secrets WHERE owner_kind='mcp' AND owner_id=?")
      .pluck()
      .get(owned.id);
  expect(count()).toBe(1);
  const mark = () => t.db.prepare("UPDATE agents SET state='deleting' WHERE id=?").run(agent.id);
  const d = hook.mock.calls[0]?.[0];
  if (!d) throw new Error('Missing launcher');
  return { t, agent, mcp, scope, other, owned, count, mark, d };
}

it.each(['delete', 'restart'] as const)(
  'L10 AC 9, L15 AC 13: %s removes only the deleted agent’s servers and credentials',
  async (mode) => {
    const { t, agent, other, owned, count, mark, d } = await setup();
    const { id } = owned;
    const {
      value: { toolsHash },
    } = await t.client.mcp.previewTools({ id });
    await t.client.mcp.setEnabled({ id, enabled: true, toolsHash });
    await t.client.mcp.start({ id });
    expect((await t.client.mcp.getServer({ id })).status).toBe('running');
    const revoke = vi.spyOn(d.authorization, 'revoke');
    if (mode === 'restart') {
      mark();
      await t.restart(false, { locked: true });
    } else {
      await t.client.agents.delete({ id: agent.id, confirmName: agent.name });
      expect(revoke).toHaveBeenCalledWith({ serverId: id });
    }
    await expect
      .poll(
        () => t.db.prepare('SELECT id FROM agent_tombstones WHERE id=?').pluck().get(agent.id),
        POLL,
      )
      .toBe(agent.id);
    const { items } = await t.client.mcp.listServers({});
    expect(items.map((s) => s.id)).toEqual([other.id]);
    expect(count()).toBe(0);
    expect(t.db.prepare('SELECT name FROM tool_definitions WHERE origin_ref=?').all(id)).toEqual(
      [],
    );
    await expect(t.client.mcp.start({ id: owned.id })).rejects.toMatchObject({
      code: 'mcp.not_found',
    });
  },
);

it.each(['missing', 'deleting'] as const)(
  'L10 AC 9, L15 §3.4: no creation or edit with a %s agent',
  async (state) => {
    const { mcp, owned, other, scope, mark } = await setup();
    if (state === 'deleting') mark();
    const target = state === 'missing' ? { ...scope, id: 'agt_' + '0'.repeat(26) } : scope;
    const denied = { code: 'agent.not_found' };
    await expect(
      mcp.createServer({ ...remote, name: 'second', scope: target }),
    ).rejects.toMatchObject(denied);
    await expect(
      mcp.updateServer({ id: other.id, patch: { scope: target } }),
    ).rejects.toMatchObject(denied);
    if (state === 'deleting')
      await expect(
        mcp.updateServer({ id: owned.id, patch: { scope: workspace } }),
      ).rejects.toMatchObject(denied);
    expect((await mcp.getServer({ id: other.id })).scope).toEqual(workspace);
  },
);

it('L10 AC 9, L15 AC 22: an owner deleted during SDK startup cannot authorize a lease', async () => {
  const { mcp, owned, mark, d } = await setup();
  const connect = d.dialer.connect.bind(d.dialer);
  const dial = vi.spyOn(d.dialer, 'connect').mockImplementationOnce(async (...args) => {
    const peer = await connect(...args);
    mark();
    return peer;
  });
  const preview = () =>
    mcp.previewTools({ id: owned.id }).then(
      () => true,
      () => false,
    );
  const first = await preview();
  expect(dial).toHaveBeenCalledOnce();
  expect(first).toBe(false);
  expect(await preview()).toBe(false);
  expect(dial).toHaveBeenCalledOnce();
});

it('L10 AC 9: a failed server cleanup leaves the agent recoverable with no new leases', async () => {
  const { t, agent, mcp, owned, d, count } = await setup();
  vi.spyOn(d.authorization, 'revoke').mockRejectedValueOnce(new Error('interrupted removal'));
  await expect(t.client.agents.delete({ id: agent.id, confirmName: agent.name })).rejects.toThrow();
  expect(t.db.prepare('SELECT state FROM agents WHERE id=?').pluck().get(agent.id)).toBe(
    'deleting',
  );
  await expect(mcp.previewTools({ id: owned.id })).rejects.toMatchObject({
    code: 'agent.not_found',
  });
  await t.restart();
  await expect.poll(count, POLL).toBe(0);
  await expect
    .poll(
      () => t.db.prepare('SELECT id FROM agent_tombstones WHERE id=?').pluck().get(agent.id),
      POLL,
    )
    .toBe(agent.id);
});

it('L10 AC 9: changing scope during an awaited authorization cleanup rechecks the owner at commit', async () => {
  const { mcp, scope, mark, d } = await setup();
  const {
    value: { id },
  } = await mcp.createServer({ ...remote, scope, name: 'oauth', authKind: 'oauth' });
  const original = d.authorization.revoke.bind(d.authorization);
  const revoke = vi.spyOn(d.authorization, 'revoke').mockImplementationOnce(async (owner) => {
    mark();
    return original(owner);
  });
  await expect(
    mcp.updateServer({ id, patch: { authKind: 'none', scope: workspace } }),
  ).rejects.toMatchObject({ code: 'agent.not_found' });
  expect(revoke).toHaveBeenCalledWith({ serverId: id });
  expect((await mcp.getServer({ id })).scope).toEqual(scope);
});
