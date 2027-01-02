import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { calls, homeOf, newId, teamOf, workersOf } from './m10-home-fixture';
import { mirrorPair, said } from './m10-mirror-fixture';
import { notesServer } from './m10-home-mcp-fixture';

/** Every call of a host is one of the agent whose run makes it (work5#13, L24b §3.2). */

const TIME = { timeout: 60_000 };
const MINUTE = 60_000;
const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));

describe.skipIf(process.platform === 'win32')('a worker of another agent', TIME, () => {
  it('L24b AC 92, L08 AC 39, L17 AC 58: works as itself for the tasks, the memories and the servers of the desktop', async () => {
    const { offer, serverId, run } = notesServer();
    const h = await pair({ writes: true });
    const home = homeOf(h);
    const workers = workersOf(h);
    const { target, team } = await teamOf(h, true);
    offer.only = h.agentId;
    const [own, other] = await Promise.all(
      [target, h.agentId].map((assigneeAgentId) =>
        h.t.client.tasks.create({ title: 'Paint', assigneeAgentId }),
      ),
    );
    const handOff = (id: string, to: string) =>
      ['task_update', { task_id: id, assignee_agent_id: to }] as [string, object];
    await h.load([
      calls(['delegate', { agent_id: target, instruction: 'Hand it over.' }]),
      calls(
        handOff(own!.value.id, h.agentId),
        handOff(other!.value.id, target),
        ['task_comment', { task_id: own!.value.id, text: 'Mine no more' }],
        ['remember', { title: 'Colour', content: 'Green.', kind: 'fact' }],
      ),
      said('Handed over'),
      said('Thanks'),
    ]);
    const { runId } = await home.starts('Work', team);
    await h.until(() => home.hostStatus(runId)).toBe('completed');
    const [worker] = workers.here();
    expect(worker).toMatchObject({ agent_id: target });
    const results = home.results(worker!.run_id);
    expect(results.map(({ tool, status, code }) => [tool, status, code])).toEqual([
      ['task_update', 'done', null],
      ['task_update', 'failed', 'guardrail.denied'],
      ['task_comment', 'done', null],
      ['remember', 'done', null],
    ]);
    expect(
      home
        .all('select assignee_agent_id as id from tasks')
        .map((row) => (row as { id: string }).id),
    ).toEqual([h.agentId, h.agentId]);
    expect(home.memories()).toMatchObject([{ agent_id: target, scope: 'agent' }]);

    // Its caller may use the server. It was not given to the worker, and asking changes nothing.
    const ids = { rootRunId: runId, runId: worker!.run_id, callId: newId('stp') } as {
      rootRunId: `run_${string}`;
      runId: `run_${string}`;
      callId: string;
    };
    const asked = home.raw.mcp.call({
      ...{ ...ids, serverId, tool: 'notes__read', input: {} },
      hostDecision: { verdict: 'allow', taint: [] },
    });
    await expect(asked).rejects.toMatchObject({ code: 'rpc.forbidden' });
    expect(run).not.toHaveBeenCalled();
    expect(home.denied()).toMatchObject([{ service: 'mcp.call' }]);

    // What comes from the backlog is the worker's as well, also when its run is over.
    await home.raw.tasks.call({
      ...{ ...ids, callId: newId('stp'), tool: 'task_comment' },
      input: { task_id: own!.value.id, text: 'Late' },
      replay: {
        ...{ seq: 1, recordedAt: h.t.clock.now(), taint: 'clean', sources: [] },
        ...{ instructionSource: 'owner', unattended: false, mode: 'auto-edit', chainDepth: 0 },
      },
    });
    expect(
      home.all(
        "select actor_agent_id as id, text from task_events where text in ('Late', 'Mine no more') order by rowid",
      ),
    ).toEqual([
      { id: target, text: 'Mine no more' },
      { id: target, text: 'Late' },
    ]);
  });

  it('L24b AC 92: a worker that it starts without a link is checked against its grants, not those of the root', async () => {
    const { offer, serverId, run } = notesServer();
    const h = await pair({ writes: true });
    const home = homeOf(h);
    const workers = workersOf(h);
    const { target, team } = await teamOf(h, true);
    offer.only = h.agentId;
    const task = (await h.t.client.tasks.create({ title: 'Paint' })).value.id;
    await h.load([
      calls(['delegate', { agent_id: target, instruction: 'Hand it over.' }]),
      { ...calls(['delegate', { instruction: 'Look at it.' }]), delayMs: MINUTE },
      { ...said('Looked'), delayMs: 600 * MINUTE },
    ]);
    const { runId } = await home.starts('Work', team);
    await h.until(() => workers.here()[0]?.state).toBe('running');
    await h.until(() => workers.there()).toHaveLength(1);
    const [own] = workers.there();
    await h.until(() => home.hostStatus(own!.run_id)).toBe('running');
    await h.asked(2);
    await h.away();
    h.p.host.clock.advance(MINUTE);
    await h.until(() => workers.there()).toHaveLength(2);
    const below = workers.there()[1]!;
    expect(below).toMatchObject({ parent_run_id: own!.run_id, depth: 2 });
    await h.back();
    await h.until(() => workers.here()).toHaveLength(2);
    expect(
      home.one('select grants_run_id as id from host_runs where run_id = ?', below.run_id),
    ).toEqual({ id: own!.run_id });

    const asking = () =>
      ({ rootRunId: runId, runId: below.run_id, callId: newId('stp') }) as {
        rootRunId: `run_${string}`;
        runId: `run_${string}`;
        callId: string;
      };
    await expect(
      home.raw.mcp.call({
        ...{ ...asking(), serverId, tool: 'notes__read', input: {} },
        hostDecision: { verdict: 'allow', taint: [] },
      }),
    ).rejects.toMatchObject({ code: 'rpc.forbidden' });
    expect(run).not.toHaveBeenCalled();
    await home.raw.tasks.call({
      ...{ ...asking(), tool: 'task_comment' },
      input: { task_id: task, text: 'Seen' },
    });
    expect(home.all("select actor_agent_id as id from task_events where text = 'Seen'")).toEqual([
      { id: target },
    ]);
  });
});
