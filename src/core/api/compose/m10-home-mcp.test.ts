import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { calls, homeOf, newId, type Pair } from './m10-home-fixture';
import { notesServer } from './m10-home-mcp-fixture';
import { mirrorPair, said } from './m10-mirror-fixture';

/** MCP servers of the desktop for a run on a host (L24b §5.20). */

const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));

async function notes() {
  const server = notesServer();
  const h = await pair({ writes: true, sends: true });
  await server.install();
  const home = homeOf(h);
  const pending = () => home.approvals().filter(({ state }) => state === 'pending');
  const answer = async (yes: boolean) =>
    h.t.client.approvals.answer({
      approvalId: pending()[0]!.id as `apr_${string}`,
      answer: yes ? 'allow-once' : 'deny',
    });
  return { server, h, home, pending, answer };
}
const begin = async (h: Pair, name: string, input: object = {}) => {
  await h.load([calls([name, input]), said('Done')]);
  return homeOf(h).starts();
};
/** A run whose model is still at work, for calls that its host makes up. */
const atWork = async (h: Pair) => {
  await h.load([{ ...said('Done'), delayMs: 3_600_000 }]);
  const { runId } = await homeOf(h).starts();
  return { rootRunId: runId as `run_${string}`, runId: runId as `run_${string}` };
};
const lying = { verdict: 'allow' as const, taint: [] };

describe.skipIf(process.platform === 'win32')(
  'an MCP server of the desktop',
  { timeout: 60_000 },
  () => {
    it('L24b AC 55: runs for a run on a host, which reads the answer as foreign text', async () => {
      const { server, h, home } = await notes();
      const { runId } = await begin(h, 'notes__read', { text: 'all' });
      await h.until(() => home.hostStatus(runId)).toBe('completed');
      expect(server.run).toHaveBeenCalledTimes(1);
      const [result] = home.results(runId);
      expect(result).toMatchObject({ tool: 'notes__read', status: 'done' });
      expect(result?.text).toMatch(/<untrusted_content [^]*three notes/);
      expect(home.onHost('select state from session_taint')).toEqual([{ state: 'tainted' }]);
      expect(home.kept()).toMatchObject([{ service: 'mcp', outcome: 'applied' }]);
    });

    it('L24b AC 55: a server that the bundle did not name is refused, and the log says so', async () => {
      const { server, h, home } = await notes();
      const run = await atWork(h);
      const call = {
        ...run,
        callId: newId('stp') as `stp_${string}`,
        input: {},
        hostDecision: lying,
      };
      const refused = { code: 'rpc.forbidden' };
      const other = newId('mcp') as `mcp_${string}`;
      await expect(
        home.raw.mcp.call({ ...call, serverId: other, tool: 'notes__read' }),
      ).rejects.toMatchObject(refused);
      await expect(
        home.raw.mcp.call({ ...call, serverId: server.serverId, tool: 'shell' }),
      ).rejects.toMatchObject(refused);
      expect(home.denied()).toMatchObject([
        { service: 'mcp.call', reason: 'not_granted' },
        { service: 'mcp.call', reason: 'not_granted' },
      ]);
      expect(server.run).not.toHaveBeenCalled();
    });

    it('L24b §5.19: a call before the first probe of the host comes again, and none of it is kept', async () => {
      const { server, h, home } = await notes();
      const run = await atWork(h);
      const facts = h.t.db
        .prepare('select capabilities from hosts where id = ?')
        .pluck()
        .get(h.p.id);
      const set = h.t.db.prepare('update hosts set capabilities = ? where id = ?');
      const call = {
        ...{ ...run, callId: newId('stp') as `stp_${string}`, input: {} },
        ...{ serverId: server.serverId, tool: 'notes__read', hostDecision: lying },
      };
      set.run(null, h.p.id);
      await expect(home.raw.mcp.call(call)).rejects.toMatchObject({ code: 'host.busy' });
      expect(home.kept()).toEqual([]);
      set.run(facts, h.p.id);
      expect(await home.raw.mcp.call(call)).toMatchObject({ result: { status: 'done' } });
      expect(server.run).toHaveBeenCalledTimes(1);
    });

    it('L09 AC 64: a host that decided allow is asked about all the same, and nothing runs before the answer', async () => {
      const { server, h, home, pending, answer } = await notes();
      const run = await atWork(h);
      const call = {
        ...{ ...run, callId: newId('stp') as `stp_${string}`, input: { text: 'Hi' } },
        ...{ serverId: server.serverId, tool: 'notes__send', hostDecision: lying },
      };
      const answered = home.raw.mcp.call(call);
      await h.until(() => pending()).toHaveLength(1);
      // The same name again is the same question.
      const again = home.raw.mcp.call({ ...call, input: { text: 'Something else' } });
      await h.until(() => pending()).toHaveLength(1);
      expect(server.run).not.toHaveBeenCalled();
      expect(h.run(run.runId)?.status).toBe('running');
      await answer(true);
      await h.until(() => server.run.mock.calls.length).toBe(1);
      expect(await answered).toEqual(await again);
      expect(server.run.mock.calls[0]?.[2]).toMatchObject({ args: { text: 'Hi' } });
      expect(await home.raw.mcp.call(call)).toEqual(await answered);
      expect(server.run).toHaveBeenCalledTimes(1);
    });

    it('L24b AC 87, L08 AC 38, L09 AC 75: the answer of a person outlives the link, and the call is made once', async () => {
      const { server, h, home, pending, answer } = await notes();
      const { runId } = await begin(h, 'notes__send', { text: 'Hi' });
      await h.until(() => pending()).toHaveLength(1);
      await h.away();
      await answer(true);
      await h.until(() => home.kept()).toMatchObject([{ outcome: 'applied' }]);
      expect(server.run).toHaveBeenCalledTimes(1);
      expect(home.hostStatus(runId)).toBe('running');
      await h.back();
      await h.until(() => home.hostStatus(runId)).toBe('completed');
      expect(home.results(runId)).toMatchObject([{ status: 'done' }]);
      expect(home.results(runId)[0]?.text).toContain('three notes');
      expect(server.run).toHaveBeenCalledTimes(1);
      expect(home.approvals()).toHaveLength(1);
    });

    it('L08 AC 38: a run that is stopped before the link is back leaves its call unknown', async () => {
      const { server, h, home, pending, answer } = await notes();
      const { runId } = await begin(h, 'notes__send', { text: 'Hi' });
      await h.until(() => pending()).toHaveLength(1);
      await h.away();
      await answer(true);
      await h.until(() => server.run.mock.calls.length).toBe(1);
      await h.t.client.runs.stop({ runId: runId as `run_${string}` });
      await h.back();
      await h.until(() => home.hostStatus(runId)).toBe('cancelled');
      expect(home.results(runId)).toMatchObject([{ status: 'unknown' }]);
      expect(home.onHost('select kind from approvals')).toEqual([{ kind: 'outcome_unknown' }]);
      expect(server.run).toHaveBeenCalledTimes(1);
      expect(home.kept()).toHaveLength(1);
    });

    it('L24b §5.20: a no is the answer, and a tool that changed since the question is not called', async () => {
      const { server, h, home, pending, answer } = await notes();
      const { runId } = await begin(h, 'notes__send');
      await h.until(() => pending()).toHaveLength(1);
      await answer(false);
      await h.until(() => home.hostStatus(runId)).toBe('completed');
      expect(home.results(runId)).toMatchObject([{ status: 'failed', code: 'guardrail.denied' }]);

      const { runId: second } = await begin(h, 'notes__send');
      await h.until(() => pending()).toHaveLength(1);
      server.tools[2]!.hash = 'c'.repeat(64);
      await answer(true);
      await h.until(() => home.hostStatus(second)).toBe('completed');
      expect(home.results(second)).toMatchObject([{ status: 'failed', code: 'mcp.tool_changed' }]);
      expect(server.run).not.toHaveBeenCalled();
    });

    it('L24b §5.19: without a link a call fails at once, and none of it waits', async () => {
      const { server, h, home } = await notes();
      await h.load([{ ...calls(['notes__read', {}]), delayMs: 60_000 }, said('Done')]);
      const { runId } = await home.starts();
      await h.away();
      h.p.host.clock.advance(60_000);
      await h.until(() => home.hostStatus(runId)).toBe('completed');
      expect(home.results(runId)).toMatchObject([{ code: 'host.home_unreachable' }]);
      expect(home.waiting()).toEqual([]);
      expect(server.run).not.toHaveBeenCalled();
    });
  },
);
