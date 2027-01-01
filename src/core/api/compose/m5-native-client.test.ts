import { expect, it, onTestFinished, vi } from 'vitest';
import * as z from 'zod';
import { ConnectionOptionsSchema } from '@koda/contracts/entities/integrations';
import { assertCanaryFreeSync, makeCanary } from '../../../../test/canaries';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { accountSummaryFixture } from '../../../../test/fixtures/integration-catalogue/account-summary';
import type { OAuthTransport } from '../../provider-net';
import * as testing from '../testing';
import { desktopFixture, type Desktop, POLL, turn } from './m4-fixture';

const id = 'github';
const name = 'github__list_repositories';
const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));
const tools = z.array(z.object({ name: z.string(), inputSchema: z.unknown() }));
const selector = z.object({
  properties: z.object({
    koda_account: z.object({ enum: z.array(z.string()), description: z.string() }),
  }),
});

async function setup() {
  const tokens = [makeCanary(), makeCanary()];
  const actors = ['west', 'east'];
  const requests: string[] = [];
  const transport: OAuthTransport = {
    checkOAuth: async () => {
      throw new Error('Unexpected OAuth discovery');
    },
    async send(request) {
      const index = tokens.findIndex(
        (token) => request.headers.get('authorization') === 'Bearer ' + token,
      );
      const actor = actors[index];
      const url = new URL(request.url);
      requests.push([request.method, url.pathname, actor].join(' '));
      if (
        !actor ||
        request.method !== 'GET' ||
        url.origin !== 'https://api.github.com' ||
        url.search ||
        request.body ||
        request.headers.has('koda_account')
      )
        return new Response(null, { status: 400 });
      if (url.pathname === '/user') return Response.json({ id: index + 1, login: actor });
      if (url.pathname === '/user/repos')
        return Response.json([{ id: index + 20, full_name: actor + '/atlas', private: true }]);
      return new Response(null, { status: 404 });
    },
  };
  const open = testing.openTestCore;
  const boot = vi
    .spyOn(testing, 'openTestCore')
    .mockImplementation((config, dir, overrides) =>
      open(config, dir, { ...overrides, connections: { transport } }),
    );
  onTestFinished(() => boot.mockRestore());
  const t = await desktop();
  async function form(index: number) {
    const { secrets } = t.client;
    const {
      value: { requestId },
    } = await secrets.createForm({
      purposeKey: 'integrations.connect',
      target: { kind: 'integration-connect', id },
      fields: [
        { name: 'token', label: 'Token', kind: 'secret', required: true, secretKind: 'api-key' },
      ],
    });
    await secrets.submitRequested({ requestId, value: tokens[index]! });
    return requestId;
  }
  async function calls() {
    const recorded = await t.calls();
    assertCanaryFreeSync({
      markers: tokens,
      payloads: [
        recorded,
        t.db.prepare('select payload from events').all(),
        t.db.prepare('select * from integration_activity').all(),
      ],
    });
    return recorded;
  }
  return { t, form, calls, requests };
}

async function send(t: Desktop, conversationId: string) {
  const { value } = await t.client.sessions.send({
    conversationId,
    text: 'List available repositories.',
    uploadIds: [],
    delivery: 'queue',
  });
  return value.runId;
}

it('L16 AC 23 control: submitting a connection form alone authorizes no request and discloses no credential', async () => {
  const { t, form, calls, requests } = await setup();
  expect(ConnectionOptionsSchema.safeParse({ token: makeCanary() }).success).toBe(false);
  await form(0);
  const { conversationId } = await t.chat();
  await t.load([turn([{ text: 'Ready' }])]);
  await t.waitForRun(await send(t, conversationId));
  expect(await calls()).toHaveLength(1);
  expect(requests).toEqual([]);
});

it('L16 AC 2: integrations.list matches the renderer summary for the same GitHub accounts', async () => {
  const t = await desktop();
  const { agent } = await t.chat();
  const { agent: other } = await t.chat('Other');
  const sample = accountSummaryFixture(agent.id, other.id);
  const add = t.db.prepare(`INSERT INTO integration_accounts
    (id, integration_id, external_id, name, handle, status, connected_at, is_default, auth_method)
    VALUES (?, 'github', ?, ?, ?, ?, ?, ?, 'token')`);
  const link = t.db.prepare(
    'INSERT INTO integration_account_agents (account_id, agent_id) VALUES (?, ?)',
  );
  for (const row of sample.accounts) {
    add.run(
      row.id,
      row.handle,
      row.name,
      row.handle,
      row.status,
      Date.parse(row.connectedAt),
      Number(row.isDefault),
    );
    for (const agentId of row.agentIds) link.run(row.id, agentId);
  }
  const integrations = await t.client.integrations.list({});
  expect(integrations.find((row) => row.id === id)).toMatchObject(sample.expected);
});

async function accounts() {
  const f = await setup();
  const { t, requests, form } = f;
  const api = t.client.integrations;
  async function connect(index: number) {
    const { value } = await api.startConnect({
      id,
      method: 'token',
      mode: index ? { kind: 'add' } : { kind: 'new' },
      input: { secretFormId: await form(index) },
    });
    for await (const frame of await api.connectFlow(value)) {
      if (frame.type !== 'items') continue;
      for (const event of frame.items) {
        if (event.state === 'completed') return event.accountId;
        if (event.state === 'failed') throw new Error(event.error.code);
      }
    }
    throw new Error('Connection ended without an account');
  }
  const west = await connect(0);
  const east = await connect(1);
  expect(east).not.toBe(west);
  expect(requests).toEqual(['GET /user west', 'GET /user east']);
  const { agent, conversationId } = await t.chat();
  const agentId = agent.id;
  await api.setScopeEnabled({ id, scopeId: 'pr:write', enabled: true });
  await api.setAgentAccess({ id, agentId, access: 'read', askFirst: false });
  const { value } = await api.setAccountAgents({ id, accountId: east, agentIds: [agentId] });
  expect(value.accounts).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: west, handle: 'west', isDefault: true, agentIds: [agentId] }),
      expect.objectContaining({ id: east, handle: 'east', isDefault: false, agentIds: [agentId] }),
    ]),
  );
  requests.length = 0;
  async function run(args: Record<string, string>, delayMs = 0) {
    await t.load([
      { ...turn([{ toolCall: { name, args } }]), delayMs },
      turn([{ text: 'Finished' }]),
    ]);
    return send(t, conversationId);
  }
  async function offered() {
    const [first] = await f.calls();
    const list = tools.parse(first?.['tools']);
    expect(list.map((tool) => tool.name)).not.toContain('github__create_pull_request');
    const schema = list.find((tool) => tool.name === name)?.inputSchema;
    const { koda_account } = selector.parse(schema).properties;
    expect(koda_account.enum).toEqual([west, east]);
    for (const actor of ['west', 'east']) expect(koda_account.description).toContain(actor);
  }
  return { ...f, api, east, west, run, offered, agentId };
}

it.each(['east', 'west'])(
  'L16 AC 6, L16 AC 8, L16 AC 13 and L09 AC 7: explicit or default GitHub read uses only %s',
  async (actor) => {
    const { t, api, agentId, east, west, requests, calls, run, offered } = await accounts();
    const explicit = actor === 'east';
    const runId = await run(explicit ? { koda_account: east } : {});
    await t.waitForRun(runId);
    await offered();
    expect(requests).toEqual(['GET /user/repos ' + actor]);
    const recorded = await calls();
    expect(recorded).toHaveLength(2);
    expect(JSON.stringify(recorded[1]?.['prompt'])).toContain(actor + '/atlas');
    const { items } = await api.listActivity({ integrationId: id });
    expect(items.filter((item) => item.runId === runId)).toMatchObject([
      { agentId, accountId: explicit ? east : west, result: 'success' },
    ]);
  },
);

it('L08 AC 18: clearing overrides cannot turn a declared GitHub write into a read', async () => {
  const { t } = await accounts();
  const { value } = await t.client.tools.setOverride({
    name: 'github__create_pull_request',
    classes: [],
  });
  expect(value.effectiveClasses).toContain('write');
});

it.each(['unlink', 'replace grant'])(
  'L16 AC 7: %s while the model is answering denies the stale selection without fallback',
  async (change) => {
    const { t, api, east, agentId, requests, run, offered, calls } = await accounts();
    const runId = await run({ koda_account: east }, 1000);
    await expect
      .poll(async () => {
        t.clock.advance(0);
        return (await calls()).length;
      }, POLL)
      .toBe(1);
    await offered();
    if (change === 'unlink') await api.setAccountAgents({ id, accountId: east, agentIds: [] });
    else {
      await api.setAgentAccess({ id, agentId, access: 'off', askFirst: true });
      await api.setAgentAccess({ id, agentId, access: 'read', askFirst: true });
    }
    const linked = (await api.get({ id })).accounts.filter((a) => a.agentIds.includes(agentId));
    expect(linked.map((a) => a.handle)).toEqual(['west']);
    t.clock.advance(1000);
    await t.waitForRun(runId);
    expect(requests).toEqual([]);
    expect(
      t.db
        .prepare('select status,error_code from tool_calls where run_id=? and tool_name=?')
        .get(runId, name),
    ).toEqual({ status: 'denied', error_code: 'guardrail.denied' });
    const recorded = await calls();
    expect(recorded).toHaveLength(2);
    expect(JSON.stringify(recorded[1]?.['prompt'])).toContain('guardrail.denied');
  },
);
