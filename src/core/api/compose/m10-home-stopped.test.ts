import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { KodaError } from '../../kernel';
import { asking, questionsOf, signIn, taking } from './m10-computer-fixture';
import { calls, homeOf, newId, workersOf, type Pair } from './m10-home-fixture';
import { notesServer } from './m10-home-mcp-fixture';
import { lie, mirrorPair, replaced, said } from './m10-mirror-fixture';

/** What a run on a host may still have of this desktop when it is over, or was told to end. */

const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));
type RunId = `run_${string}`;
const codeOf = (asked: Promise<unknown>) =>
  asked.then(
    (answer) => answer,
    (error: { code: string }) => error.code,
  );

async function notes() {
  const server = notesServer();
  const h = await pair({ writes: true, sends: true });
  await server.install();
  const home = homeOf(h);
  const { pending, answer } = questionsOf(h);
  const cards = () => home.approvals().map(({ state }) => state);
  const begin = async (name: string, input: object = {}) => {
    await h.load([calls([name, input]), said('Done')]);
    return (await home.starts()).runId as RunId;
  };
  return { server, h, home, pending, answer, cards, begin };
}
/** A run that has nothing to say for an hour. */
async function working(h: Pair) {
  await h.load([{ ...said('Done'), delayMs: 3_600_000 }]);
  return (await homeOf(h).starts()).runId as RunId;
}
const call = (serverId: `mcp_${string}`, runId: RunId, tool = 'notes__read') => ({
  ...{ rootRunId: runId, runId, callId: newId('stp') as `stp_${string}`, serverId, tool },
  ...{ input: { text: 'all' }, hostDecision: { verdict: 'allow' as const, taint: [] } },
});
const search = (runId: RunId, rootRunId = runId) => ({
  ...{ rootRunId, runId, query: 'anything', limit: 5 },
});
const stop = (h: Pair, runId: RunId) => h.t.client.runs.stop({ runId });

describe.skipIf(process.platform === 'win32')('a run that is over', { timeout: 60_000 }, () => {
  it('R5330: the question for a value ends with the stop of its run, and nothing is sent', async () => {
    const h = await pair();
    const { ref } = await signIn(h);
    const { pending } = questionsOf(h);
    const sent = taking(h);
    const asked = await asking(h, ref);
    const { runId } = asked as unknown as { runId: RunId };
    const reply = homeOf(h).raw.vault.requestFill(asked);
    await h.until(() => pending()).toHaveLength(1);
    await stop(h, runId);
    expect(pending()).toEqual([]);
    expect(homeOf(h).kept()).toMatchObject([{ outcome: 'denied' }]);
    expect(await reply).toEqual({ status: 'denied', code: 'guardrail.denied' });
    await h.until(() => homeOf(h).hostStatus(runId)).toBe('cancelled');
    expect(homeOf(h).one('select state, resolution_reason as why from approvals')).toEqual({
      ...{ state: 'cancelled', why: 'run_stopped' },
    });
    expect(sent).toEqual([]);
  });

  it('R5330: the question ends when the copy is cut from a host that lied', async () => {
    const h = await pair();
    const { conversationId: local } = await h.t.chat('Local');
    await h.t.load([said('Mine')]);
    const mine = (await h.send(local, 'Here')).runId;
    await h.t.waitForRun(mine);
    const { ref } = await signIn(h);
    const { pending } = questionsOf(h);
    const sent = taking(h);
    const asked = await asking(h, ref);
    const { runId } = asked as unknown as { runId: RunId };
    const reply = codeOf(homeOf(h).raw.vault.requestFill(asked));
    await h.until(() => pending()).toHaveLength(1);
    lie(h, 'sessions', 'events', (page: { events: { runId?: string; payload: object }[] }) => ({
      ...page,
      events: page.events.map((event) =>
        event.runId === runId ? { ...event, payload: { ...event.payload, runId: mine } } : event,
      ),
    }));
    await h.t.client.runs.pause({ runId }).catch(() => undefined);
    await h.until(() => h.run(runId)?.error_code).toBe('host.mirror_invalid');
    expect(pending()).toEqual([]);
    expect(homeOf(h).kept()).toMatchObject([{ outcome: 'denied' }]);
    await reply;
    expect(sent).toEqual([]);
  });

  it('R5330, R5331: a stop ends the question for a call, and no card says that it may have happened', async () => {
    const { server, h, home, pending, cards, begin } = await notes();
    const runId = await begin('notes__send', { text: 'Hi' });
    await h.until(() => pending()).toHaveLength(1);
    await stop(h, runId);
    expect(pending()).toEqual([]);
    await h.until(() => home.hostStatus(runId)).toBe('cancelled');
    await h.until(() => h.run(runId)?.status).toBe('cancelled');
    expect(home.results(runId)).toMatchObject([{ status: 'cancelled', code: null }]);
    expect(home.onHost('select kind from approvals')).toEqual([]);
    expect(cards()).toEqual(['cancelled']);
    expect(server.run).not.toHaveBeenCalled();
  });

  it('R5331: the same without a link: the host hears that nothing was done before it ends the run', async () => {
    const { server, h, home, pending, cards, begin } = await notes();
    const runId = await begin('notes__send', { text: 'Hi' });
    await h.until(() => pending()).toHaveLength(1);
    await h.away();
    await stop(h, runId);
    expect(pending()).toEqual([]);
    expect(home.kept()).toMatchObject([{ outcome: 'denied' }]);
    await h.back();
    await h.until(() => home.hostStatus(runId)).toBe('cancelled');
    await h.until(() => h.run(runId)?.status).toBe('cancelled');
    expect(home.onHost('select kind from approvals')).toEqual([]);
    expect(cards()).toEqual(['cancelled']);
    expect(server.run).not.toHaveBeenCalled();
  });

  it.each([
    ['a stop that nobody told', "update host_runs set pending_control = 'stop'"],
    ['a copy that was cut', "update sessions set sync_state = 'detached' where mirror_of not null"],
  ])('R5330: a yes is held against the run as it is then: %s', async (_name, change) => {
    const { server, h, home, pending, answer, begin } = await notes();
    await begin('notes__send', { text: 'Hi' });
    await h.until(() => pending()).toHaveLength(1);
    h.t.db.exec(change);
    await answer(true);
    await h.until(() => home.kept()).toMatchObject([{ outcome: 'denied' }]);
    expect(server.run).not.toHaveBeenCalled();
  });

  it('R5330: a yes sends no value when the run was stopped in between', async () => {
    const h = await pair();
    const { ref } = await signIn(h);
    const { pending, answer } = questionsOf(h);
    const sent = taking(h);
    const reply = homeOf(h).raw.vault.requestFill(await asking(h, ref));
    await h.until(() => pending()).toHaveLength(1);
    h.t.db.exec("update host_runs set pending_control = 'stop'");
    await answer(true);
    expect(await reply).toEqual({ status: 'denied', code: 'guardrail.denied' });
    expect(sent).toEqual([]);
  });

  it.each([
    [
      'refuses the stop',
      () => {
        throw new KodaError('host.busy');
      },
    ],
    ['says that it stopped and goes on', () => ({ known: true })],
  ])('R5332: a stopped run gets nothing more from here when its host %s', async (_name, does) => {
    const { server, h, home } = await notes();
    const runId = await working(h);
    const asked = call(server.serverId, runId);
    const before = await home.raw.mcp.call(asked);
    replaced(h, 'runs', 'control', (honest, input) =>
      (input as { action: string }).action === 'stop' ? does() : honest(input),
    );
    await stop(h, runId);
    await h.until(() => h.hostRun(runId)).toMatchObject({ state: 'accepted' });
    for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
    expect(h.hostRun(runId)).toMatchObject({ pending_control: 'stop' });

    expect(await codeOf(home.raw.mcp.call(call(server.serverId, runId)))).toBe('rpc.forbidden');
    expect(await codeOf(home.raw.memory.search(search(runId)))).toBe('rpc.forbidden');
    const said = { op: 'remember' as const, input: { title: 'A', content: 'B', kind: 'fact' } };
    const write = { ...said, rootRunId: runId, runId };
    const callId = newId('stp') as `stp_${string}`;
    expect(await codeOf(home.raw.memory.write({ ...write, callId }))).toBe('rpc.forbidden');
    expect(home.denied().map(({ reason }) => reason)).toEqual(Array(3).fill('run_stopped'));
    // What waited there is not lost: it is decided when the run is over.
    const replay = {
      ...{ seq: 1, recordedAt: 0, taint: 'clean' as const, sources: [], chainDepth: 0 },
      ...{ instructionSource: 'owner' as const, unattended: false, mode: 'auto-edit' as const },
    };
    expect(await codeOf(home.raw.memory.write({ ...write, callId, replay }))).toBe('host.busy');
    expect(home.kept()).toHaveLength(1);
    // An answer that is here is only said again.
    expect(await home.raw.mcp.call(asked)).toEqual(before);
    expect(server.run).toHaveBeenCalledTimes(1);
  });

  it('R5332: a stop of the first run of a tree counts for the runs under it', async () => {
    const h = await pair();
    const home = homeOf(h);
    await h.load([
      calls(['delegate', { instruction: 'Look.' }]),
      { ...said('Slow'), delayMs: 3_600_000 },
    ]);
    const root = (await home.starts()).runId as RunId;
    await h.until(() => workersOf(h).here()[0]?.state).toBe('running');
    const runId = workersOf(h).here()[0]!.run_id as RunId;
    expect(await home.raw.memory.search(search(runId, root))).toHaveProperty('result');
    h.t.db.prepare("update host_runs set pending_control = 'stop' where run_id = ?").run(root);
    expect(await codeOf(home.raw.memory.search(search(runId, root)))).toBe('rpc.forbidden');
  });

  it('R5333: with the kill switch engaged a host reads nothing here, and hears what it had', async () => {
    const { server, h, home } = await notes();
    const runId = await working(h);
    const asked = call(server.serverId, runId);
    const before = await home.raw.mcp.call(asked);
    // A host that does not obey the switch either.
    replaced(h, 'link', 'killSwitch', () => ({ ok: true, pausedRunIds: [] }));
    await h.t.client.guardrails.engageKillSwitch({});
    expect(await codeOf(home.raw.memory.search(search(runId)))).toBe('guardrail.killed');
    expect(await codeOf(home.raw.mcp.call(call(server.serverId, runId)))).toBe('guardrail.killed');
    expect(await home.raw.mcp.call(asked)).toEqual(before);
    expect(server.run).toHaveBeenCalledTimes(1);
    await h.t.client.guardrails.releaseKillSwitch({ confirm: true });
    expect(await home.raw.memory.search(search(runId))).toHaveProperty('result');
  });
});
