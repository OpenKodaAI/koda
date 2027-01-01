import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { assertCanaryFreeSync, makeCanary } from '../../../../test/canaries';
import { tableForm } from '../../../../test/fixtures/agent-validation-table';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { tokenAccount } from './m5-grants-fixture';
import { mirrorPair, said } from './m10-mirror-fixture';
import { onHost, uses, vendors } from './m10-mirror-mcp-fixture';

/** The accounts and the variables that a run brings to a host (L16 §5.11, L24b §5.10). */

const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));
const TIME = { timeout: 60_000 };
const tool = 'vercel__list_projects';
const id = 'vercel';

/** An account whose agent works on the host. The vendor writes down who asked. */
async function account(allowed: boolean) {
  const token = makeCanary();
  const other = makeCanary();
  const seen: string[] = [];
  const asked: string[] = [];
  vendors((request) => {
    const { pathname } = new URL(request.url);
    const key = request.headers.get('authorization');
    const who = key === `Bearer ${token}` ? 'one' : key === `Bearer ${other}` ? 'two' : undefined;
    if (!who) return new Response(null, { status: 401 });
    if (pathname === '/v2/user')
      return Response.json({ user: { id: who, username: `tester-${who}`, name: 'Tester' } });
    seen.push(pathname);
    asked.push(who);
    return Response.json({ projects: [{ id: 'site', name: 'Site' }] });
  });
  const h = await pair({ full: true });
  const { integrations } = h.t.client;
  const accountId = await tokenAccount(h.t, id, token);
  await integrations.setAgentAccess({ id, agentId: h.agentId, access: 'read', askFirst: false });
  await integrations.setAccountAgents({ id, accountId, agentIds: [h.agentId] });
  const allow = async (value: boolean) => {
    const { value: asked } = await integrations.setAllowOnHosts({ id, accountId, allow: value });
    if ('challenge' in asked)
      await integrations.setAllowOnHosts({
        ...{ id, accountId, allow: value, challenge: asked.challenge },
      });
  };
  if (allowed) await allow(true);
  return { ...{ h, token, other, seen, asked, accountId, allow }, ...onHost(h) };
}
const nowhere = ({ h }: { h: Awaited<ReturnType<typeof pair>> }, markers: string[]) =>
  assertCanaryFreeSync({
    markers,
    roots: [h.p.home],
    payloads: [
      h.host.prepare('select * from link_runs').all(),
      h.t.db.prepare('select * from host_runs').all(),
      h.p.host.sink.records,
    ],
  });

describe.skipIf(process.platform === 'win32')('accounts of a run on a host', TIME, () => {
  it('L16 AC 25: a token with "Allow on hosts" works on the host, and is only in its memory', async () => {
    const s = await account(true);
    const { h } = s;
    await h.load([uses(tool, { teamId: 'team' }), said('Done')]);
    const { runId } = await h.send(await h.talk(), 'Which projects?');
    await h.until(() => h.run(runId)).toMatchObject({ status: 'completed' });
    expect(s.callsOf(runId)).toEqual([{ tool_name: tool, status: 'done', error_code: null }]);
    expect(s.seen).toEqual(['/v9/projects']);
    const { tools, credentialRefs } = s.bundle(runId);
    expect(tools.names).toContain(tool);
    expect(tools.accounts).toMatchObject([
      { integrationId: id, accountId: s.accountId, via: 'host', credentials: [{ field: 'token' }] },
    ]);
    expect(tools.grants).toEqual([{ integrationId: id, access: 'read', requiresApproval: false }]);
    expect(credentialRefs.map(({ kind }) => kind).sort()).toEqual(['integration', 'provider']);
    nowhere(s, [s.token]);
  });

  it('L16 AC 25: a token without it stays here, and the next run after a "no" has none', async () => {
    const s = await account(true);
    const { h } = s;
    const use = uses(tool, { teamId: 'team' });
    await h.load([use, said('Done'), use, said('The same')]);
    const conversationId = await h.talk();
    const first = await h.send(conversationId, 'Which projects?');
    await h.until(() => h.run(first.runId)).toMatchObject({ status: 'completed' });
    await s.allow(false);
    const second = await h.send(conversationId, 'And now?');
    await h.until(() => h.run(second.runId)).toMatchObject({ status: 'completed' });

    const { tools, credentialRefs, home } = s.bundle(second.runId);
    expect(tools.names).not.toContain(tool);
    expect(tools.grants).toEqual([]);
    expect(tools.accounts).toMatchObject([{ via: 'home', credentials: [] }]);
    expect(tools.mcpTools).toContainEqual(
      expect.objectContaining({ serverId: s.accountId, name: tool, via: 'home' }),
    );
    expect(tools.mcpTools.filter(({ via }) => via === 'host')).toEqual([]);
    expect(home.mcp).toMatchObject([
      { serverId: s.accountId, tools: tools.mcpTools.map(({ name }) => name) },
    ]);
    expect(credentialRefs.map(({ kind }) => kind)).toEqual(['provider']);
    // The desktop made the call of the second run.
    expect(s.callsOf(second.runId)).toEqual([
      { tool_name: tool, status: 'done', error_code: null },
    ]);
    expect(s.seen).toEqual(['/v9/projects', '/v9/projects']);
    // The host forgot who may use it.
    expect(h.host.prepare('select * from integration_grants').all()).toEqual([]);
    nowhere(s, [s.token]);
  });

  it('L24b §5.20: a run with the token and a run without it use the same tool at the same time', async () => {
    const s = await account(true);
    const { h } = s;
    const { integrations, agents } = h.t.client;
    const form = tableForm(h.connectionId, { modelId: h.modelId, name: 'Vale' });
    const agentId = (await agents.create({ form })).value.id;
    const stays = await tokenAccount(h.t, id, s.other);
    await integrations.setAgentAccess({ id, agentId, access: 'read', askFirst: false });
    await integrations.setAccountAgents({ id, accountId: s.accountId, agentIds: [h.agentId] });
    await integrations.setAccountAgents({ id, accountId: stays, agentIds: [agentId] });

    const use = uses(tool, { teamId: 'team' });
    await h.load([use, { ...use, delayMs: 600_000 }, use, said('Mine'), said('Done')]);
    const long = await h.send(await h.talk(), 'Which projects, and again later?');
    await h.until(() => s.asked).toEqual(['one']);
    const calls = async () => (await h.calls()).length;
    await h.until(calls).toBe(2);
    const short = await h.send(await h.talk('Beside it', agentId), 'Which ones?');
    await h.until(() => h.run(short.runId)).toMatchObject({ status: 'completed' });
    expect(s.asked).toEqual(['one', 'two']);
    h.p.host.clock.advance(600_000);
    await h.until(() => h.run(long.runId)).toMatchObject({ status: 'completed' });
    expect(s.asked).toEqual(['one', 'two', 'one']);
    expect(s.callsOf(long.runId)).toMatchObject([{ status: 'done' }, { status: 'done' }]);
    nowhere(s, [s.token, s.other]);
  });

  it('L24b §5.10: a value that cannot be made is left out, and the run goes on without it', async () => {
    const s = await account(true);
    const { h } = s;
    // It stops working after the bundle was made and before its value goes.
    h.t.db.exec(
      `create temp trigger gone after update of state on host_runs when new.state = 'accepted'
         begin update integration_accounts set status = 'error'; end`,
    );
    const again = { ...uses(tool, { teamId: 'team' }), delayMs: 5_000 };
    await h.load([uses(tool, { teamId: 'team' }), again, said('Done')]);
    const { runId } = await h.send(await h.talk(), 'Which projects?');
    const late = { tool_name: tool, status: 'failed', error_code: 'host.credential_expired' };
    await h.until(() => s.callsOf(runId)).toMatchObject([late]);
    expect(s.seen).toEqual([]);
    // It works again, and the desktop tries again before a minute is over.
    h.t.db.exec("drop trigger gone; update integration_accounts set status = 'connected'");
    const sent = () => h.linkCalls().filter((name) => name === 'hostlink.runs.credentials').length;
    const before = sent();
    h.t.clock.advance(60_000);
    await h.until(sent).toBeGreaterThan(before);
    h.p.host.clock.advance(5_000);
    await h.until(() => h.run(runId)).toMatchObject({ status: 'completed' });
    expect(s.callsOf(runId)).toMatchObject([late, { status: 'done' }]);
    expect(s.seen).toEqual(['/v9/projects']);
  });

  it('L24b §5.5: the variables of a host are there for the shell of a run, and a secret one is not on its disk', async () => {
    const h = await pair({ full: true });
    const secret = makeCanary();
    const { secrets, hosts, guardrails } = h.t.client;
    const { value: form } = await secrets.createForm({
      target: { kind: 'host', id: h.p.id },
      purposeKey: 'hosts.form',
      fields: [
        {
          ...{ name: 'env_DEPLOY', label: 'DEPLOY', kind: 'secret', required: true },
          secretKind: 'generic',
        },
      ],
    });
    await secrets.submitRequested({ requestId: form.requestId, values: { env_DEPLOY: secret } });
    const mode = h.t.db.prepare('update hosts set mode = ? where id = ?');
    // Nobody can choose this mode yet, so an edit refuses it.
    mode.run('agentless', h.p.id);
    await hosts.update({
      id: h.p.id,
      patch: {
        secretFormId: form.requestId,
        env: [
          { key: 'STAGE', value: 'test' },
          { key: 'KODA_RUN', value: 'mine' },
          { key: 'DEPLOY', secret: true },
        ],
      },
    });
    mode.run('remote-core', h.p.id);
    await guardrails.setAllowUnsandboxed({ hostId: h.p.id, value: true, acknowledge: true });
    const command =
      'printf "%s %s " "$STAGE" "$KODA_RUN"; printf "%s " "$FLAG"; printf %s "$DEPLOY" | sha256sum';
    await h.load([uses('shell', { command, env: { FLAG: 'mine-too' } }), said('Done')]);
    const { runId } = await h.send(await h.talk(), 'Print them');
    await h.until(() => h.run(runId)).toMatchObject({ status: 'completed' });
    const { bundle, callsOf } = onHost(h);
    expect(callsOf(runId)).toMatchObject([{ status: 'done' }]);
    const last = JSON.stringify((await h.calls()).at(-1));
    expect(last).toContain(`test ${runId} mine-too `);
    expect(last).toContain(createHash('sha256').update(secret).digest('hex'));
    expect(bundle(runId).credentialRefs.map(({ kind }) => kind)).toContain('env');
    expect(JSON.stringify(bundle(runId))).not.toContain(secret);
  });
});
