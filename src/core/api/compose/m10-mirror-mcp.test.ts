import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { assertCanaryFreeSync, makeCanary } from '../../../../test/canaries';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { gone } from '../../../../test/fixtures/processes';
import { KEPT_AFTER_MS } from '../../secrets';
import { mirrorPair, said } from './m10-mirror-fixture';
import { HTTP_URL, httpServer, uses, vendors, withServers } from './m10-mirror-mcp-fixture';

/** The MCP servers of a run on a host that has a Core (L15 §5.15, L24b §5.20). */

const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));
const TIME = { timeout: 60_000 };
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

describe.skipIf(process.platform === 'win32')('MCP servers of a run on a host', TIME, () => {
  it('L24b AC 35: only the servers that are set to this host start there', async () => {
    const s = await withServers(pair);
    const { h } = s;
    const there = await s.stdio('there', h.p.id);
    const here = await s.stdio('here');
    const [before, home] = [there.started().length, here.started().length];
    await h.load([uses(there.tool), said('Done')]);
    const conversationId = await h.talk();
    const { runId } = await h.send(conversationId, 'Look');
    await h.until(() => h.run(runId)).toMatchObject({ status: 'completed' });

    expect(s.callsOf(runId)).toEqual([{ tool_name: there.tool, status: 'done', error_code: null }]);
    // The Core of the host started it, with the value that came for this run.
    expect(there.started().slice(before)).toMatchObject([
      { args: ['there'], key: sha256(there.secret) },
    ]);
    expect(here.started()).toHaveLength(home);
    expect(h.host.prepare('select name from mcp_servers').pluck().all()).toEqual(['there']);
    const { tools } = s.bundle(runId);
    expect(tools.mcpServers).toMatchObject([{ id: there.id, name: 'there' }]);
    expect(tools.mcpTools).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ serverId: there.id, name: there.tool, via: 'host' }),
        expect.objectContaining({ serverId: here.id, name: here.tool, via: 'home' }),
      ]),
    );
    // The model of the run was offered it, and the person sees the call on this computer.
    const [first] = await h.calls();
    expect(JSON.stringify(first)).toContain(there.tool);
    expect(JSON.stringify(h.logs(conversationId).here)).toContain(there.tool);
  });

  it('L15 AC 32: a token of an HTTP server is not in the bundle, and a value of a host server is only in memory there', async () => {
    const token = makeCanary();
    const http = httpServer(token);
    vendors(http.answer);
    const s = await withServers(pair);
    const { h } = s;
    const there = await s.stdio('there', h.p.id);
    const web = await s.approve({
      ...{ name: 'web', transport: 'http', url: HTTP_URL, authKind: 'headers' },
      headers: [{ name: 'Authorization', secretFormId: await s.form(`Bearer ${token}`) }],
    });
    await h.load([uses(there.tool), said('Done')]);
    const { runId } = await h.send(await h.talk(), 'Look');
    await h.until(() => h.run(runId)).toMatchObject({ status: 'completed' });

    const { tools, credentialRefs } = s.bundle(runId);
    expect(tools.mcpServers).toMatchObject([{ id: there.id }]);
    expect(tools.mcpTools).toContainEqual(
      expect.objectContaining({ serverId: web.id, name: web.tool, via: 'home' }),
    );
    expect(credentialRefs.map(({ kind }) => kind).sort()).toEqual(['mcp-env', 'provider']);
    // It came with the credentials of the run, and nowhere else.
    expect(there.started().at(-1)?.key).toBe(sha256(there.secret));
    expect(h.linkCalls()).toContain('hostlink.runs.credentials');
    assertCanaryFreeSync({
      markers: [token, there.secret],
      roots: [h.p.home],
      payloads: [
        h.host.prepare('select * from link_runs').all(),
        h.t.db.prepare('select * from host_runs').all(),
        h.p.host.sink.records,
      ],
    });
  });

  it('L15 §5.15: a definition that the host sees otherwise is not used until the desktop reviews it', async () => {
    const s = await withServers(pair);
    const { h } = s;
    const there = await s.stdio('there', h.p.id);
    there.says('Looks and sends');
    await h.load([uses(there.tool), said('Done')]);
    const { runId } = await h.send(await h.talk(), 'Look');
    await h.until(() => h.run(runId)).toMatchObject({ status: 'completed' });
    expect(s.callsOf(runId)).toMatchObject([
      { tool_name: there.tool, status: 'failed', error_code: 'mcp.tool_changed' },
    ]);
    expect(h.host.prepare('select state from mcp_tools').pluck().all()).toEqual(['changed']);
  });

  it('L24b §5.15: a run whose tools do not fit in a bundle fails here, with the reason', async () => {
    const s = await withServers(pair);
    const { h } = s;
    const long = 'Looks. '.repeat(100_000);
    await s.stdio('here', undefined, long);
    const { runId } = await h.send(await h.talk(), 'Look');
    await h
      .until(() => h.run(runId))
      .toMatchObject({ status: 'failed', error_code: 'host.bundle_too_large' });
    expect(h.hostRunsOf(runId)).toEqual([]);
  });

  it('L24b AC 93: a server of a stopped run ends on the host, and one of a finished run ends later', async () => {
    const s = await withServers(pair);
    const { h } = s;
    const there = await s.stdio('there', h.p.id);
    const slow = said('Slow', { delayMs: 3_600_000 });
    await h.load([uses(there.tool), said('Done'), uses(there.tool), slow]);
    const first = await h.send(await h.talk(), 'Look');
    await h.until(() => h.run(first.runId)).toMatchObject({ status: 'completed' });
    const pid = there.started().at(-1)!.pid;
    expect(gone(pid)).toBe(false);
    await h.later(KEPT_AFTER_MS);
    await h.until(() => gone(pid)).toBe(true);

    const second = await h.send(await h.talk(), 'Again');
    await h.until(() => s.callsOf(second.runId)).toMatchObject([{ status: 'done' }]);
    const next = there.started().at(-1)!.pid;
    expect(gone(next)).toBe(false);
    await h.t.client.runs.stop({ runId: second.runId });
    await h.until(() => gone(next)).toBe(true);
  });
});
