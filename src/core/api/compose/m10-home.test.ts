import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { calls, homeOf, type Pair } from './m10-home-fixture';
import { mirrorPair, said } from './m10-mirror-fixture';

/** The home services with two real Cores (L24b §3.2, §5.19). */

const TIME = { timeout: 30_000 };
const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));
const NOTE = { title: 'Colour', content: 'The door is green.', kind: 'fact' } as const;
const remember = (more: object = {}) => ['remember', { ...NOTE, ...more }] as [string, object];

const SKILL = {
  ...{ name: 'paint-door', title: 'Paint', description: 'How to paint a door' },
  instructions: 'Take a brush.',
};
/** Time to take the link away before the model answers. */
const later = (turn: object) => ({ ...turn, delayMs: 700 });

/** Answers yes to everything that waits here. */
async function allow(h: Pair) {
  const home = homeOf(h);
  for (const { id, state } of home.approvals())
    if (state === 'pending')
      await h.t.client.approvals.answer({
        approvalId: id as `apr_${string}`,
        answer: 'allow-once',
      });
}

describe.skipIf(process.platform === 'win32')('what a run on a host asks its desktop', TIME, () => {
  it('L08 AC 31: a write goes to the desktop, which decides it as one of a host', async () => {
    const h = await pair();
    const home = homeOf(h);
    await h.load([calls(remember()), said('Noted')]);
    const conversationId = await h.talk();
    await h.ask(conversationId, 'Keep it');
    const { runId } = h.t.db
      .prepare('select id as runId from runs where conversation_id = ?')
      .get(conversationId) as { runId: string };
    const [result] = home.results(runId);
    expect(result).toMatchObject({ tool: 'remember', status: 'done' });
    // Everything of a host is tainted, so it is asked here and not there.
    expect(JSON.parse(result!.text)).toMatchObject({ status: 'pending_approval' });
    expect(home.kept()).toMatchObject([{ call_id: result!.callId, outcome: 'pending_approval' }]);
    expect(home.onHost('select 1 from memories')).toEqual([]);
    await allow(h);
    expect(home.memories()).toMatchObject([{ title: 'Colour', status: 'active' }]);
    await h.until(() => home.kept()[0]?.outcome).toBe('applied');
  });

  it('L11 §5.5: a run on a host begins with what the desktop recalls for it, and can look for more', async () => {
    const h = await pair();
    const { memory } = h.t.client;
    const note = {
      title: 'Gate',
      content: 'The gate is red.',
      kind: 'fact',
      pinned: false,
    } as const;
    await memory.create({ ...note, scope: 'agent', agentId: h.agentId });
    await h.load([calls(['memory_search', { query: 'gate' }]), said('Red')]);
    const conversationId = await h.talk();
    await h.ask(conversationId, 'What colour is the gate?');
    const [first] = (await h.calls()) as { tools: { name: string }[] }[];
    // Nothing is pinned, and still this agent has a memory.
    expect(first!.tools.map(({ name }) => name)).toEqual(
      expect.arrayContaining(['remember', 'forget_memory', 'memory_search']),
    );
    expect(JSON.stringify(first)).toContain('Recalled memory:\\n- [fact] Gate');
    expect(homeOf(h).onHost('select 1 from memories')).toEqual([]);
  });

  it('L24b AC 32: without a link writes wait, reads fail, and each write happens once afterwards', async () => {
    const h = await pair({ writes: true });
    const home = homeOf(h);
    await h.load([
      later(
        calls(
          remember(),
          ['create_skill', SKILL],
          ['task_create', { title: 'Paint' }],
          ['knowledge_search', { query: 'door' }],
        ),
      ),
      said('Went on'),
    ]);
    const { runId, conversationId } = await home.starts('Keep it');
    await h.away();
    await h.until(() => home.hostStatus(runId)).toBe('completed');

    const results = home.results(runId);
    expect(results.map(({ tool, status, code }) => [tool, status, code])).toEqual([
      ...[
        ['remember', 'done', null],
        ['create_skill', 'done', null],
        ['task_create', 'done', null],
      ],
      ['knowledge_search', 'failed', 'host.home_unreachable'],
    ]);
    const [kept, skill, task] = results;
    expect(JSON.parse(kept!.text)).toEqual({
      ...{ memory_id: null, status: 'deferred', callId: kept!.callId },
    });
    expect(JSON.parse(skill!.text)).toMatchObject({ skill_id: null, status: 'deferred' });
    expect(JSON.parse(task!.text)).toMatchObject({ status: 'deferred' });
    expect(home.waiting().map(({ seq, state }) => [seq, state])).toEqual([
      ...[
        [1, 'pending'],
        [2, 'pending'],
        [3, 'pending'],
      ],
    ]);
    expect(home.kept()).toEqual([]);

    await h.back();
    await h.until(() => home.waiting().filter(({ state }) => state === 'pending')).toEqual([]);
    await h.until(() => h.run(runId)?.status).toBe('completed');
    // The task is done and can never be asked for again. The other two wait for a person.
    expect(home.kept()).toMatchObject([
      { call_id: kept!.callId, outcome: 'pending_approval', seq: 1 },
      { call_id: skill!.callId, outcome: 'pending_approval', seq: 2 },
    ]);
    expect(home.all('select title from tasks')).toEqual([{ title: 'Paint' }]);
    await h
      .until(() => h.logs(conversationId).here.length)
      .toBe(h.logs(conversationId).there.length);
    const { here, there } = h.logs(conversationId);
    expect(here).toEqual(there);
    const told = there.filter(({ type }) => type === 'home.deferred_result');
    expect(told.map(({ payload }) => (JSON.parse(payload) as { service: string }).service)).toEqual(
      [...['home.memory.write', 'home.skills.write', 'home.tasks.call']],
    );
  });
});
