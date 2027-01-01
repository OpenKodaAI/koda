import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { upload } from './m4-fixture';
import { awaitStatus } from './m4-knowledge-fixture';
import { tokenAccount } from './m5-grants-fixture';
import { automation, installRow, optIn } from './m10-autonomy-fixture';
import { allowOnHosts } from './m10-installs-events-fixture';
import { mirrorPair } from './m10-mirror-fixture';
import { httpServer, HTTP_URL, person, vendors } from './m10-mirror-mcp-fixture';

/** What a person reads before an automation goes to a host (L18 §5.13.6). */

const TIME = { timeout: 60_000 };
const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));

describe.skipIf(process.platform === 'win32')('what a host gets with an automation', TIME, () => {
  it('L18 §5.13.6: is told before it goes, with what keeps it here', async () => {
    const token = 'http-token';
    const http = httpServer(token);
    vendors((request) =>
      request.url === HTTP_URL
        ? http.answer(request)
        : Response.json({ user: { id: 'usr_1', email: 'ada@example.test', username: 'ada' } }),
    );
    const h = await pair();
    const { automations, integrations, knowledge, memory } = h.t.client;
    const id = (await automation(h)) as never;
    const ask = () => automations.hostCopies({ id, hostId: h.p.id });
    await expect(ask()).rejects.toMatchObject({ code: 'automation.host_not_autonomous' });
    await optIn(h);
    expect(await ask()).toEqual({
      memory: { entries: 0, bytes: 0 },
      ...{ knowledge: [], accounts: [], servers: [], models: [] },
    });

    // The other model runs on this computer, where the host does not reach it.
    const agent = async () => (await h.t.client.agents.get({ id: h.agentId })).rev;
    const { modelId } = h.t.model;
    const other = async (fallbackModelId: string | null) =>
      h.t.client.agents.update({
        ...{ id: h.agentId, rev: await agent() },
        patch: { fallbackModelId: fallbackModelId as never, fallbackAllowCrossing: true },
      });
    await other(modelId);
    expect((await ask()).models).toEqual([modelId]);
    await other(null);
    expect((await ask()).models).toEqual([]);

    const note = { kind: 'fact', pinned: false, title: 'Gate', content: 'É azul' } as const;
    await memory.create({ ...note, scope: 'agent', agentId: h.agentId });
    // It belongs to every agent and stays.
    await memory.create({ ...note, title: 'All', scope: 'workspace' });
    const items: string[] = [];
    for (const name of ['a.md', 'b.md']) {
      const uploads = [await upload(h.t.client, name, Buffer.from(`# ${name}\n\nThe gate.`))];
      const { value } = await knowledge.addFiles({ agentId: h.agentId, uploads });
      items.push(value.items[0]!.id);
      await awaitStatus(h.t, value.items[0]!.id, 'indexed');
    }
    await knowledge.setHostCopy({ id: items[1] as never, enabled: true });

    const { form, approve } = person(h);
    await approve({
      ...{ name: 'notes', transport: 'http', url: HTTP_URL, authKind: 'headers' },
      headers: [{ secretFormId: await form(`Bearer ${token}`), name: 'Authorization' }],
    });
    const accountId = await tokenAccount(h.t, 'vercel', 'vercel-token');
    await integrations.setAgentAccess({
      ...{ id: 'vercel', agentId: h.agentId, access: 'read', askFirst: false },
    });
    await integrations.setAccountAgents({ id: 'vercel', accountId, agentIds: [h.agentId] });
    const known = { integrationId: 'vercel', accountId, label: expect.any(String) as string };
    const before = await ask();
    expect(before).toMatchObject({
      refusal: 'integration_not_allowed_on_host',
      memory: { entries: 1, bytes: 4 + 7 },
      knowledge: [
        { itemId: items[0], name: 'a.md', onHosts: false },
        { itemId: items[1], name: 'b.md', onHosts: true },
      ],
      accounts: [{ ...known, way: 'allow' }],
      servers: ['notes'],
    });
    for (const { bytes } of before.knowledge) expect(bytes).toBeGreaterThan(8);
    await allowOnHosts(h, 'vercel', accountId);
    // Its tools need a page of this computer. They wait for it, and the automation goes.
    const database = 'acc_01KDVDNA0047C4FEZDQK8YZGPG';
    h.t.db.exec(`insert into integration_accounts (id, integration_id, external_id, name, handle,
        auth_method, connected_at) values ('${database}', 'postgres', 'db', 'Shop', 'db', 'token', 1);
      insert into integration_grants (integration_id, agent_id, access, updated_at)
        values ('postgres', '${h.agentId}', 'read', 1);
      insert into integration_account_agents (account_id, agent_id)
        values ('${database}', '${h.agentId}')`);
    expect(await ask()).toMatchObject({
      accounts: [
        { integrationId: 'postgres', accountId: database, label: 'Shop · db', way: 'here' },
        { ...known, way: 'copy' },
      ],
    });
    expect((await ask()).refusal).toBeUndefined();

    // Nothing of it was sent by asking, and what a person paused is asked about first.
    expect(installRow(h, id)).toBeUndefined();
    await automations.setEnabled({ id, enabled: false });
    expect(await ask()).toMatchObject({ refusal: 'not_confirmed' });

    // Everything of it is made again at each link, and it is the same as long as nothing changed.
    await automations.setEnabled({ id, enabled: true });
    await automations.installOnHost({ id, hostId: h.p.id, copyKnowledge: true });
    await h.until(() => installRow(h, id)).toMatchObject({ state: 'installed' });
    const made = () => {
      const { generation, template_sha256: digest } = installRow(h, id)!;
      return { generation, digest };
    };
    const first = made();
    for (const _ of [1, 2]) {
      await h.away();
      await h.back();
      const reached = h.t.clock.now();
      await h
        .until(() => String(installRow(h, id)?.observed_json).match(/"at":(\d+)/)?.[1])
        .toSatisfy((at: string) => Number(at) >= reached);
    }
    expect(made()).toEqual(first);
    await memory.create({ ...note, title: 'Door', scope: 'agent', agentId: h.agentId });
    await h.until(() => made().digest).not.toBe(first.digest);
    await h.until(() => installRow(h, id)).toMatchObject({ state: 'installed' });
    expect(made().generation).toBeLessThan(Number(first.generation) + 3);
  });
});
