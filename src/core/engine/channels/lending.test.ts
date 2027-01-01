import { afterEach, expect, it } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { countSlots } from '../scheduler/slots';
import { channelHarness, type ChannelHarness } from './testing';

let h: ChannelHarness;
afterEach(() => h.close());

function setup(options: Parameters<typeof channelHarness>[1], limits: Record<string, number> = {}) {
  h = channelHarness(migratedTestDb(), options);
  const [ada = '', bob = '', cleo = ''] = ['Ada', 'Bob', 'Cleo'].map(
    (name) => h.addAgent(name, { taskLimit: limits[name] ?? 5 }).agentId,
  );
  return { ada, bob, cleo, team: h.team(ada, bob, cleo) };
}
const last = () => h.workers().at(-1)?.run_id ?? '';
const agentSlots = (id: string) => countSlots(h.db).agent.count(id);
const waiting = () =>
  h.db.conn.prepare("select count(*) from runs where status in ('queued', 'held')").pluck().get();
const assign = async (runId: string, agentId: string) =>
  (
    (await h.call('channel_assign', runId, { agentId, instruction: 'Do' })).output as {
      workerId: string;
    }
  ).workerId;

it('L06 AC 72: a chain back to an agent at its limit runs on the slot of the first run', async () => {
  const { ada, bob, team } = setup({}, { Bob: 1 });
  const root = h.send(team, '@Bob start').runId;
  h.pass();
  const outer = h.call('delegate', root, { agent_id: ada, instruction: 'One' });
  h.pass();
  const middle = last();
  expect(h.run(middle)).toMatchObject({ status: 'running', lender_run_id: null });
  const inner = h.call('delegate', middle, { agent_id: bob, instruction: 'Two' });
  h.pass();
  const deepest = last();
  expect(h.run(deepest)).toMatchObject({ status: 'running', depth: 2, lender_run_id: root });
  expect(agentSlots(bob)).toBe(1);
  h.end(deepest, 'two');
  expect((await inner).output).toMatchObject({ result: 'two' });
  expect(agentSlots(bob)).toBe(1);
  h.end(middle, 'one');
  await outer;
  h.end(root, 'done');
  expect(agentSlots(bob)).toBe(0);
  expect(waiting()).toBe(0);
});

it('L19 AC 21: two workers that both delegate to themselves finish with every limit full', async () => {
  const { bob, team } = setup({ globalLimit: 3, connectionLimit: 3 }, { Bob: 2 });
  const root = h.send(team, 'Go').runId;
  const a = await assign(root, bob);
  const b = await assign(root, bob);
  h.pass();
  expect([h.status(a), h.status(b)]).toEqual(['running', 'running']);
  const calls = [a, b].map((id) => h.call('delegate', id, { instruction: `Part of ${id}` }));
  h.pass();
  const children = h.workers().slice(2);
  expect(children.map((w) => h.status(w.run_id))).toEqual(['running', 'running']);
  expect(children.map((w) => h.run(w.run_id)['lender_run_id'])).toEqual([a, b]);
  for (const child of children) h.end(child.run_id, 'part');
  for (const { output } of await Promise.all(calls))
    expect(output).toMatchObject({ result: 'part' });
  h.end(a, 'A');
  h.end(b, 'B');
  h.end(root, 'done');
  expect(waiting()).toBe(0);
});

it('L19 AC 21: with one slot for everything, a chain still completes', async () => {
  const { ada, bob, team } = setup(
    { globalLimit: 1, connectionLimit: 1, limits: { activePerConversation: 1 } },
    { Ada: 1, Bob: 1 },
  );
  const root = h.send(team, '@Bob start').runId;
  h.pass();
  const outer = h.call('delegate', root, { agent_id: ada, instruction: 'One' });
  h.pass();
  const middle = last();
  const inner = h.call('delegate', middle, { agent_id: bob, instruction: 'Two' });
  h.pass();
  const deepest = last();
  expect(h.run(deepest)).toMatchObject({ status: 'running', lender_run_id: root });
  h.end(deepest, 'two');
  await inner;
  h.end(middle, 'one');
  expect((await outer).output).toMatchObject({ result: 'one' });
});

it('a caller lends its slot to one worker at a time', async () => {
  const { bob, team } = setup({}, { Bob: 1 });
  const root = h.send(team, '@Bob start').runId;
  h.pass();
  const calls = ['x', 'y'].map((instruction) => h.call('delegate', root, { instruction }));
  h.pass();
  const [first = '', second = ''] = h
    .workers()
    .slice(1)
    .map((w) => w.run_id);
  expect(h.status(first)).toBe('running');
  expect(h.run(second)).toMatchObject({ status: 'held', hold_reason: 'agent-busy' });
  expect(agentSlots(bob)).toBe(1);
  h.end(first, 'x');
  h.pass();
  expect(h.status(second)).toBe('running');
  h.end(second, 'y');
  await Promise.all(calls);
});

it.each(['finish', 'fail', 'stop', 'kill'] as const)(
  'the slot is back once after the worker ends by %s',
  async (how) => {
    const { bob, team } = setup({}, { Bob: 1 });
    const root = h.send(team, '@Bob start').runId;
    h.pass();
    const call = h.call('delegate', root, { instruction: 'x' });
    h.pass();
    const child = last();
    if (how === 'finish') h.end(child, 'x');
    if (how === 'fail') h.fail(child, 'provider.server_error');
    if (how === 'stop') h.core.commands.stop({ runId: child }, 'local-desktop');
    if (how === 'kill') h.core.transitions.apply(child, 'kill', 'system');
    expect(agentSlots(bob)).toBe(1);
    const other = h.team(bob);
    const next = h.send(other, 'Next').runId;
    h.pass();
    expect(h.run(next)).toMatchObject({ status: 'held', hold_reason: 'agent-busy' });
    h.core.commands.stop({ runId: root }, 'local-desktop');
    await call;
    h.pass();
    expect(h.status(next)).toBe('running');
    expect(agentSlots(bob)).toBe(1);
  },
);

it('a lowered limit does not strand a worker whose caller holds a slot', async () => {
  const { team } = setup({ globalLimit: 5 });
  const roots = [h.send(team, '@Bob start').runId];
  const other = h.team(h.addAgent('Dora').agentId);
  roots.push(h.send(other, 'Go').runId);
  h.pass();
  h.setGlobalLimit(1);
  const calls = roots.map((id) => h.call('delegate', id, { instruction: 'x' }));
  h.pass();
  const children = h.workers().filter((w) => w.origin === 'delegate');
  expect(children.map((w) => h.status(w.run_id))).toEqual(['running', 'running']);
  for (const child of children) h.end(child.run_id, 'x');
  await Promise.all(calls);
});

it('the third assigned worker of a conversation waits its turn', async () => {
  const { bob, cleo, team } = setup({});
  const root = h.send(team, 'Go').runId;
  const ids = [await assign(root, bob), await assign(root, cleo), await assign(root, bob)];
  h.pass();
  expect(ids.map((id) => h.status(id))).toEqual(['running', 'running', 'held']);
  expect(h.run(ids[2] ?? '')).toMatchObject({ hold_reason: 'channel-limit' });
  expect(h.worker(ids[2] ?? '').state).toBe('queued');
  // Another conversation has its own places.
  const other = h.team(bob, cleo);
  const there = await assign(h.send(other, 'Go').runId, cleo);
  h.pass();
  expect(h.status(there)).toBe('running');
  h.end(ids[0] ?? '', 'done');
  h.pass();
  expect(h.status(ids[2] ?? '')).toBe('running');
});
