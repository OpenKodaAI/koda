import { mkdirSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { POLL, desktopFixture, turn } from './m4-fixture';
import { remoteOf } from './m10-remote-fixture';
import { EVERY, answer, asked, refusal, waiting } from './m10-trust-fixture';
import { call, done, withHostAgent } from './m10-host-agent-fixture';
import { hourly, routineDesk } from './m7-routine-fixture';
import { channelDesktop } from './m7-channels-fixture';
import { statusWindow } from './m8-status-fixture';

/** Criteria of earlier milestones, asked by a paired phone through the encrypted channel. */

const routes = () => startFakeProviderServer([...defaultRoutes]);
const desktop = desktopFixture(routes);
const LOCAL_ONLY = { code: 'rpc.forbidden', messageRef: { params: { reason: 'local_only' } } };

it('L15 AC 21: a phone adds, allows, imports and installs no server', async () => {
  const t = await desktop();
  const { client } = await (await remoteOf(t)).device(EVERY);
  const id = 'mcp_01JF0000000000000000000000';
  const url = 'https://api.example.test/';
  for (const work of [
    client.mcp.createServer({
      name: 'x',
      scope: { kind: 'workspace' },
      transport: 'http',
      url,
    }),
    client.mcp.consent({ id, configHash: 'a'.repeat(64) }),
    client.mcp.applyImport({ candidates: [] }),
    client.mcp.installRuntime({ kind: 'node' }),
  ])
    expect(await refusal(work)).toMatchObject(LOCAL_ONLY);
  expect(await client.mcp.listServers({})).toEqual(await t.client.mcp.listServers({}));
  expect(await waiting(t)).toEqual([]);
});

it('L16 AC 15, L16 AC 26: a phone takes access to an account away, and gives none', async () => {
  const t = await desktop();
  const { client } = await (await remoteOf(t)).device(EVERY);
  const { agent } = await t.chat('Ada');
  const { agent: other } = await t.chat('Bob');
  const accountId = `acc_${'1'.repeat(26)}` as const;
  t.db
    .prepare(
      `insert into integration_accounts (id, integration_id, external_id, name, handle, is_default,
         connected_at, auth_method) values (?, 'linear', 'x', 'Ada', 'ada', 1, 0, 'token')`,
    )
    .run(accountId);
  const id = 'linear';
  const link = (agentIds: string[]) => ({ id, accountId, agentIds: agentIds as never });
  const grant = (access: 'off' | 'read' | 'write', askFirst = true) =>
    ({ id, agentId: agent.id, access, askFirst }) as const;
  const stored = () =>
    t.db.prepare('select agent_id, access, ask_first from integration_grants order by 1').all();
  await t.client.integrations.setAgentAccess(grant('read'));
  const before = stored();
  for (const work of [
    client.integrations.setAgentAccess(grant('write')),
    client.integrations.setAgentAccess(grant('read', false)),
    client.integrations.setScopeEnabled({ id, scopeId: 'read', enabled: true }),
    client.integrations.setAccountAgents(link([agent.id, other.id])),
  ])
    expect(await refusal(work)).toMatchObject(LOCAL_ONLY);
  expect(stored()).toEqual(before);
  await t.client.integrations.setAgentAccess(grant('write', false));
  await client.integrations.setAgentAccess(grant('read'));
  expect(stored()).toEqual(before);
  await client.integrations.setAccountAgents(link([]));
  expect(stored()).toMatchObject([{ access: 'off' }]);
  expect(await waiting(t)).toEqual([]);
});

it('L18 AC 69: a phone adds no check to an automation and starts none that was imported', async () => {
  const d = await routineDesk(() => channelDesktop(desktop));
  const { client } = await (await remoteOf(d.t)).device(EVERY);
  const agentId = (await d.agent('Rune')) as `agt_${string}`;
  const draft = { name: 'Daily', agentId, prompt: 'Write it', trigger: hourly, destination: { kind: 'none', label: '' } } as const; // prettier-ignore
  const precheck = { argv: ['true'] };
  const { automations } = client;
  expect(await refusal(automations.create({ ...draft, precheck } as never))).toMatchObject({
    code: 'rpc.forbidden',
  });
  expect(d.routines()).toEqual([]);
  const { value } = await automations.create(draft);
  const { id } = value;
  for (const work of [
    automations.update({ id: id as never, patch: { precheck } as never }),
    automations.setPrecheck({ id, argv: ['true'] }),
  ])
    expect(await refusal(work)).toMatchObject({ code: 'rpc.forbidden' });
  expect(d.rows('select precheck_argv from automations')).toEqual([{ precheck_argv: null }]);
  await automations.setEnabled({ id, enabled: false });
  await automations.setEnabled({ id, enabled: true });
  expect(d.routine(id).enabled).toBe(1);
  d.t.db
    .prepare("update automations set enabled = 0, paused_reason = 'import' where id = ?")
    .run(id);
  expect(await refusal(automations.setEnabled({ id, enabled: true }))).toMatchObject({
    code: 'rpc.forbidden',
  });
  expect(d.routine(id)).toMatchObject({ enabled: 0, paused_reason: 'import' });
  await d.t.client.automations.setEnabled({ id, enabled: true });
  expect(d.routine(id)).toMatchObject({ enabled: 1, paused_reason: null });
});

const agentWithHost = withHostAgent(routes);
const get = (url: string) =>
  new Promise<string>((resolve, reject) => {
    request(url, { agent: false }, (answer) => void text(answer).then(resolve, reject))
      .on('error', reject)
      .end();
  });
const freePort = () =>
  new Promise<number>((resolve) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });

describe.skipIf(process.platform === 'win32')('a phone and the ports of a host', () => {
  it('L24b AC 48: opens a port that Koda saw there, and asks for every other one', async () => {
    const { t, id, folder, session, send } = await agentWithHost();
    const [port, unseen] = [await freePort(), await freePort()];
    mkdirSync(folder, { recursive: true });
    const listen = `listen(${port.toString()}, '127.0.0.1')`;
    // A command in the background outlives the Core on a host, so this one ends with its folder.
    const end = `setInterval(() => require('fs').existsSync(__filename) || process.exit(), 200);`;
    writeFileSync(
      join(folder, 'server.cjs'),
      `require('http').createServer((_, answer) => answer.end('ahoy')).${listen};${end}`,
    );
    await t.load([turn([call('shell', { command: 'node server.cjs', background: true })]), done]);
    const { runId } = await send(await session(), 'Serve it');
    await t.waitForRun(runId);
    const open = (remotePort: number, remoteHost?: string) =>
      client.hosts.forwards.open({ hostId: id, remotePort, ...(remoteHost && { remoteHost }) });
    const window = await statusWindow(t);
    // Koda looks for the ports of its own programs every few seconds.
    await expect
      .poll(async () => {
        t.clock.advance(5_000);
        await new Promise((resolve) => setImmediate(resolve));
        return (window.now()?.ports ?? []).map((row) => row.port);
      }, POLL)
      .toContain(port);
    const { client } = await (await remoteOf(t)).device(EVERY);

    const { value } = await open(port, '127.0.0.1');
    expect(value).toMatchObject({ hostId: id, remotePort: port, state: 'open' });
    expect(await get(value.localUrl)).toBe('ahoy');
    expect(await waiting(t)).toEqual([]);

    for (const [there, host] of [
      [80, '169.254.169.254'],
      [port, '169.254.169.254'],
      [unseen, '127.0.0.1'],
    ] as const) {
      const call = refusal(open(there, host));
      const one = await asked(t, 'hosts.forwards.open');
      expect(await t.client.hosts.forwards.list({ hostId: id })).toEqual([value]);
      expect(await refusal(client.approvals.answer({ approvalId: one.id, answer: 'allow-once' }))).toMatchObject({ code: 'approval.forbidden_principal' }); // prettier-ignore
      await answer(t, one, 'deny');
      expect(await call).toMatchObject({ code: 'remote.call_denied' });
      expect(await t.client.hosts.forwards.list({ hostId: id })).toEqual([value]);
    }
  });
});
