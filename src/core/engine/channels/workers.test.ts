import type { Id } from '@koda/contracts/ids';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { channelHarness, type ChannelHarness } from './testing';

let h: ChannelHarness;
let ada: Id<'agt'>;
let bob: string;
let cleo: string;
let team: string;
const open = (options?: Parameters<typeof channelHarness>[1]) => {
  h = channelHarness(migratedTestDb(), options);
  ada = h.addAgent('Ada').agentId;
  bob = h.addAgent('Bob').agentId;
  cleo = h.addAgent('Cleo').agentId;
  team = h.team(ada, bob, cleo);
};
beforeEach(() => open());
afterEach(() => h.close());

/** The lead at work, with the message its cards go into. */
function lead(text = 'Go') {
  const sent = h.send(team, text);
  const messageId = h.say(sent.runId, 'On it');
  return { ...sent, card: messageId };
}
const assign = async (runId: string, agentId: string, extra = {}) =>
  (await h.call('channel_assign', runId, { agentId, instruction: 'Do it', ...extra })).output as {
    workerId: string;
    state: string;
  };
const cards = (messageId: string) => {
  const blocks = JSON.parse(
    h.db.conn.prepare('select blocks from messages where id = ?').pluck().get(messageId) as string,
  ) as { type: string; event?: string; summary?: string; name?: string }[];
  return blocks.filter((b) => b.type === 'worker');
};
const code = (value: string) => expect.objectContaining({ code: value }) as Error;
const run = (workerId: string) => h.run(h.worker(workerId).run_id);

it('L19 AC 5: the ninth assignment of a request is refused, and nothing is started', async () => {
  const { runId, messageId } = lead();
  for (let i = 0; i < 8; i += 1) await assign(runId, i % 2 ? bob : cleo);
  const before = h.db.conn.prepare('select count(*) from runs').pluck().get();
  await expect(assign(runId, bob)).rejects.toThrow(code('channel.assign_limit'));
  expect(h.workers()).toHaveLength(8);
  expect(h.db.conn.prepare('select count(*) from runs').pluck().get()).toBe(before);
  expect(h.request(messageId)).toMatchObject({ auto_assignments: 8 });
  // The next request counts from zero.
  h.end(runId, 'Done');
  expect(await assign(lead('More').runId, bob)).toMatchObject({ state: 'queued' });
});

it('L19 AC 6: a worker at depth 2 cannot delegate', async () => {
  const { runId } = lead();
  const first = await assign(runId, bob);
  h.pass();
  const child = new AbortController();
  const waiting = h.call(
    'delegate',
    first.workerId,
    { instruction: 'Part' },
    { signal: child.signal },
  );
  const second = h.workers().at(-1)?.run_id ?? '';
  expect(h.run(second)).toMatchObject({ depth: 2, parent_run_id: first.workerId });
  await expect(h.call('delegate', second, { instruction: 'Deeper' })).rejects.toThrow(
    code('worker.depth_limit'),
  );
  expect(h.workers()).toHaveLength(2);
  h.pass();
  h.end(second, 'Part done');
  expect((await waiting).output).toMatchObject({ result: 'Part done' });
});

it('the ninth delegate of a run is refused', async () => {
  const { runId } = lead();
  const calls = Array.from({ length: 8 }, (_, i) =>
    h.call('delegate', runId, { instruction: `Part ${String(i)}` }),
  );
  await expect(h.call('delegate', runId, { instruction: 'One more' })).rejects.toThrow(
    code('worker.delegate_limit'),
  );
  h.core.commands.stop({ runId }, 'local-desktop');
  await Promise.all(calls);
});

it('L19 AC 8: one assignment has no follow-up, and the final message is posted once', async () => {
  const { runId, messageId, card } = lead();
  const { workerId } = await assign(runId, bob);
  h.pass();
  h.end(runId, 'Bob does it');
  h.end(workerId, 'It is done');
  expect(h.runsOf(team)).toHaveLength(1);
  expect(h.request(messageId)).toMatchObject({ state: 'settled', followup_run_id: null });
  const posted = h.messages(team).filter((m) => m.author_agent_id === bob);
  expect(posted.map((m) => m.text)).toEqual(['It is done']);
  expect(cards(card)).toEqual([
    expect.objectContaining({ event: 'finished', summary: 'It is done', name: 'Bob' }),
  ]);
  expect(h.eventNames('worker.')).toEqual(['worker.started', 'worker.finished']);
});

it('L19 AC 9: Stop keeps the session, and Continue starts a new run in it', async () => {
  const { runId, card } = lead();
  const { workerId } = await assign(runId, bob);
  h.pass();
  const { workers } = h.core.channels;
  workers.stop(workerId, 'local-desktop');
  expect(run(workerId)).toMatchObject({ status: 'interrupted', error_code: 'run.user_stopped' });
  expect(cards(card)[0]).toMatchObject({ event: 'stopped' });
  expect(h.driverCalls.at(-1)).toMatchObject({ kind: 'abort', runId: workerId, reason: 'stop' });
  expect(() => workers.stop(workerId, 'local-desktop')).toThrow(code('worker.not_active'));

  const { runId: next } = workers.continue(workerId, 'Also the title', 'local-desktop').value;
  expect(next).not.toBe(workerId);
  expect(h.worker(workerId)).toMatchObject({ run_id: next, state: 'queued' });
  expect(h.run(next)).toMatchObject({
    session_id: h.run(workerId)['session_id'],
    parent_run_id: runId,
    root_run_id: runId,
    depth: 1,
    mode_cap_from: 'delegation',
  });
  expect(h.status(workerId)).toBe('cancelled');
  expect(cards(card)[0]).toMatchObject({ event: 'update' });
  h.pass();
  expect(h.status(next)).toBe('running');
  expect(() => workers.continue(workerId, undefined, 'local-desktop')).toThrow(
    code('worker.not_stopped'),
  );
  h.end(next, 'Done now');
  expect(h.worker(workerId)).toMatchObject({ state: 'finished', summary: 'Done now' });
  expect(cards(card)).toHaveLength(1);
});

it('L19 AC 10: Reassign gives the work to another member with what happened so far', async () => {
  const { runId, card, messageId } = lead();
  const { workerId } = await assign(runId, bob, { synthesize: true });
  h.pass();
  h.say(workerId, 'The first half is in report.md');
  const { workers } = h.core.channels;
  expect(() => workers.reassign(workerId, h.addAgent('Dora').agentId, 'local-desktop')).toThrow(
    code('channel.not_member'),
  );
  const next = workers.reassign(workerId, cleo, 'local-desktop').value.workerId;
  expect(h.worker(workerId)).toMatchObject({ state: 'cancelled' });
  expect(h.status(workerId)).toBe('cancelled');
  expect(h.worker(next)).toMatchObject({
    agent_id: cleo,
    instruction: 'Do it',
    synthesize: 1,
    request_id: messageId,
    parent_run_id: runId,
  });
  expect(cards(card).map((c) => [c.name, c.event])).toEqual([
    ['Bob', 'cancelled'],
    ['Cleo', 'started'],
  ]);
  const input = h.messages(h.worker(next).worker_conversation_id ?? '')[0]?.text;
  expect(input).toContain('Do it');
  expect(input).toContain('The first half is in report.md');
  expect(input).toContain('<untrusted source="session:');
  expect(() => workers.reassign(workerId, cleo, 'local-desktop')).toThrow(code('worker.final'));
  // The lead still gets one follow-up, for the member that did the work.
  h.end(runId, 'Working');
  h.end(next, 'All of it');
  expect(h.runsOf(team)).toHaveLength(2);
});

it('L19 AC 11: Stop in the composer ends the root and every worker, and no follow-up starts', async () => {
  const { runId, messageId } = lead();
  const first = await assign(runId, bob);
  const second = await assign(runId, cleo);
  h.pass();
  const child = h.call('delegate', first.workerId, { instruction: 'Part' });
  h.pass();
  h.core.commands.stop({ conversationId: team as `cnv_${string}` }, 'local-desktop');
  await child;
  expect(h.status(runId)).toBe('cancelled');
  expect(h.workers().map((w) => w.state)).toEqual(['cancelled', 'cancelled', 'cancelled']);
  for (const w of [first, second]) expect(h.status(w.workerId)).toBe('cancelled');
  expect(h.request(messageId)).toMatchObject({ state: 'cancelled' });
  h.pass();
  h.core.channels.tick();
  expect(h.runsOf(team)).toHaveLength(1);
});

it('L19 AC 11: after the root ended, Stop still ends the workers of the open request', async () => {
  const { runId } = lead();
  const { workerId } = await assign(runId, bob);
  h.pass();
  h.end(runId, 'Bob does it');
  h.core.commands.stop({ conversationId: team as `cnv_${string}` }, 'local-desktop');
  expect(h.status(workerId)).toBe('cancelled');
  expect(h.status(runId)).toBe('completed');
});

it('L19 AC 14: nobody below the root run works with more than the root may do', async () => {
  const root = h.send(team, 'Go').runId;
  const set = (id: string, permissionMode: 'ask' | 'full-access') =>
    h.agents.set(id, { ...h.agents.get(id)!, permissionMode });
  set(bob, 'full-access');
  const { workerId } = await assign(root, bob);
  expect(run(workerId)).toMatchObject({ permission_mode: 'ask', mode_cap_from: 'delegation' });
  h.core.commands.stop({ runId: root }, 'local-desktop');

  set(ada, 'full-access');
  set(bob, 'ask');
  set(cleo, 'full-access');
  const top = h.send(team, 'Again').runId;
  expect(h.run(top)).toMatchObject({ permission_mode: 'full-access' });
  const middle = await assign(top, bob);
  h.pass();
  const wait = h.call('delegate', middle.workerId, { agent_id: cleo, instruction: 'Part' });
  const deepest = h.workers().at(-1)?.run_id ?? '';
  expect(h.run(deepest)).toMatchObject({ agent_id: cleo, depth: 2, permission_mode: 'ask' });
  h.core.commands.stop({ runId: top }, 'local-desktop');
  await wait;
});

it('L19 AC 16: removing a member ends its work here and only here', async () => {
  const { runId } = lead();
  const { workerId } = await assign(runId, bob);
  h.pass();
  const other = h.team(bob);
  const elsewhere = h.send(other, 'Hi').runId;
  h.send(team, '@Bob and you?');
  const { members } = h.core.channels;
  members.remove({ conversationId: team, agentId: bob }, 'local-desktop');
  expect(h.status(workerId)).toBe('cancelled');
  expect(h.workers().map((w) => w.state)).toEqual(['cancelled', 'cancelled']);
  expect(h.status(elsewhere)).toBe('running');
  expect(h.status(runId)).toBe('running');
  expect(() => members.remove({ conversationId: team, agentId: ada }, 'local-desktop')).toThrow(
    code('channel.cannot_remove_lead'),
  );
});

it('L19 AC 18: only a member, or an agent the automation prompt names, can be delegated to', async () => {
  h.close();
  open({
    deps: {
      automationPrompt: (run) => (run.automation_run_id ? 'Ask @Dora for the numbers' : null),
    },
  });
  const dora = h.addAgent('Dora').agentId;
  const { runId } = lead();
  await expect(h.call('delegate', runId, { agent_id: dora, instruction: 'x' })).rejects.toThrow(
    code('worker.target_not_allowed'),
  );
  expect(h.workers()).toEqual([]);
  h.db.write((tx) =>
    tx.conn.prepare("update runs set automation_run_id = 'arn_1' where id = ?").run(runId),
  );
  const wait = h.call('delegate', runId, { agent_id: dora, instruction: 'Numbers' });
  h.pass();
  h.end(h.workers()[0]?.run_id ?? '', '42');
  expect((await wait).output).toMatchObject({ result: '42' });
  const outsider = h.addAgent('Eve').agentId;
  await expect(h.call('delegate', runId, { agent_id: outsider, instruction: 'x' })).rejects.toThrow(
    code('worker.target_not_allowed'),
  );
});

it('L19 AC 19: a worker of a tainted caller is tainted before its first step', async () => {
  const { runId } = lead();
  h.taint(h.run(runId)['session_id'] as string, 'exposed');
  const exposed = await assign(runId, bob);
  expect(h.levels.get(h.worker(exposed.workerId).session_id)).toBe('exposed');
  h.taint(h.run(runId)['session_id'] as string, 'tainted');
  const { workerId } = await assign(runId, bob);
  expect(h.status(workerId)).toBe('queued');
  expect(h.levels.get(h.worker(workerId).session_id)).toBe('tainted');
});

it('L19 AC 24: a model the caller cannot reach starts nothing; a reachable one is used', async () => {
  h.close();
  open({ deps: { isReachable: (_from, to) => to.endsWith(':model-b') } });
  const { runId } = lead();
  const own = h.run(runId)['model_id'] as string;
  const other = own.replace(':model-a', ':model-b');
  await expect(
    h.call('delegate', runId, { instruction: 'x', model: 'prv_9:paid' }),
  ).rejects.toThrow(code('worker.model_not_allowed'));
  expect(h.workers()).toEqual([]);
  const wait = h.call('delegate', runId, { instruction: 'x', model: other });
  const child = h.workers()[0];
  expect(child).toMatchObject({ model_id: other, agent_id: null });
  h.core.commands.stop({ runId }, 'local-desktop');
  await wait;
});

it('L19 AC 26, L09 AC 52: what replaces a tainted worker starts tainted', async () => {
  const { runId } = lead();
  const { workerId } = await assign(runId, bob);
  h.pass();
  h.taint(h.worker(workerId).session_id, 'tainted');
  const next = h.core.channels.workers.reassign(workerId, cleo, 'local-desktop').value.workerId;
  expect(h.levels.get(h.worker(next).session_id)).toBe('tainted');
  expect(h.levels.get(h.run(runId)['session_id'] as string)).toBeUndefined();
});

it('L19 AC 30: a worker that fails before it started is failed', async () => {
  const { runId, card } = lead();
  const { workerId } = await assign(runId, bob);
  h.pass();
  h.fail(workerId, 'provider.auth_failed');
  expect(h.worker(workerId)).toMatchObject({ state: 'failed', summary: 'provider.auth_failed' });
  expect(cards(card)[0]).toMatchObject({ event: 'failed' });
});

it('L19 AC 30: a budget hold shows as waiting, before the first start as queued', async () => {
  const { runId, card } = lead();
  const { workerId } = await assign(runId, bob);
  h.hold(bob, 'budget');
  h.pass();
  expect(h.status(workerId)).toBe('held');
  expect(h.worker(workerId)).toMatchObject({ state: 'queued', started_at: null });
  h.hold(bob, null);
  h.pass();
  h.pass();
  expect(h.worker(workerId)).toMatchObject({ state: 'running' });
  h.core.transitions.apply(workerId, 'budget_hold', 'system');
  expect(h.worker(workerId)).toMatchObject({ state: 'waiting' });
  expect(cards(card)[0]).toMatchObject({ event: 'update' });
  h.pass();
  h.pass();
  expect(h.worker(workerId)).toMatchObject({ state: 'running' });
  expect(cards(card)[0]).toMatchObject({ event: 'update' });
  expect(h.eventNames('worker.')).toEqual(['worker.started']);
});

it('L19 AC 30: the final message of a delegated worker goes to the caller only', async () => {
  const { runId } = lead();
  const wait = h.call('delegate', runId, { agent_id: bob, instruction: 'Part' });
  const child = h.workers()[0]?.run_id ?? '';
  h.pass();
  h.end(child, 'The answer');
  expect(await wait).toMatchObject({
    output: { session_id: h.run(child)['session_id'], result: 'The answer' },
  });
  expect(h.messages(team).filter((m) => m.author_agent_id === bob)).toEqual([]);
  const failing = h.call('delegate', runId, { agent_id: bob, instruction: 'Other part' });
  h.pass();
  h.fail(h.workers()[1]?.run_id ?? '', 'provider.server_error');
  expect(await failing).toMatchObject({ isError: true, output: { state: 'failed' } });
});

it('a result ends the worker with its message once, and later calls are refused', async () => {
  const { runId } = lead();
  const { workerId } = await assign(runId, bob);
  h.pass();
  expect(h.available(workerId)).toEqual(['channel_reply', 'channel_result', 'delegate']);
  await h.call('channel_reply', workerId, { markdown: 'Half way' });
  await h.call('channel_result', workerId, { markdown: 'Finished' });
  await expect(h.call('channel_result', workerId, { markdown: 'Again' })).rejects.toThrow(
    code('worker.final'),
  );
  h.end(workerId, 'Trailing words');
  const said = h.messages(team).filter((m) => m.author_agent_id === bob);
  expect(said.map((m) => m.text)).toEqual(['Half way', 'Finished']);
  expect(h.worker(workerId)).toMatchObject({ state: 'finished', summary: 'Finished' });
});

it('the lead can cancel a worker of its own request, and none of another', async () => {
  const { runId } = lead();
  const { workerId } = await assign(runId, bob);
  const other = h.team(ada, bob);
  const foreign = h.send(other, 'Go').runId;
  await expect(h.call('channel_cancel', foreign, { workerId, reason: 'no' })).rejects.toThrow(
    code('rpc.not_found'),
  );
  await h.call('channel_cancel', runId, { workerId, reason: 'Not needed' });
  expect(h.worker(workerId)).toMatchObject({ state: 'cancelled', summary: 'Not needed' });
});

it('L09 §5.6.1: a run for somebody from outside gives no work to anybody', async () => {
  const { runId } = lead();
  expect(h.available(runId)).toContain('channel_assign');
  h.db.write((tx) =>
    tx.conn.prepare("update runs set instruction_source = 'external' where id = ?").run(runId),
  );
  for (const name of ['channel_assign', 'channel_transfer', 'delegate'])
    expect(h.available(runId)).not.toContain(name);
  await expect(assign(runId, bob)).rejects.toThrow(code('tool.unavailable'));
  await expect(h.call('channel_transfer', runId, { agentId: bob, note: 'Yours' })).rejects.toThrow(
    code('tool.unavailable'),
  );
  expect(h.workers()).toEqual([]);
});

it('a refused delivery does not stop the worker from ending', async () => {
  const { runId } = lead();
  const { workerId } = await assign(runId, bob);
  h.pass();
  h.ctx.maintenance.add(team);
  h.end(workerId, 'Done');
  h.ctx.maintenance.delete(team);
  expect(h.worker(workerId).state).toBe('finished');
});

it('a worker that was a day in the queue is cancelled', async () => {
  const { runId } = lead();
  h.hold(bob, 'offline');
  const { workerId } = await assign(runId, bob);
  h.clock.advance(23 * 3_600_000);
  h.core.channels.tick();
  expect(h.worker(workerId).state).toBe('queued');
  h.clock.advance(2 * 3_600_000);
  h.core.channels.tick();
  expect(h.worker(workerId).state).toBe('cancelled');
});

it('a card in a message the user deleted does not keep the worker from ending', async () => {
  const { runId, card } = lead();
  const { workerId } = await assign(runId, bob);
  h.pass();
  h.db.write((tx) =>
    tx.conn.prepare("update messages set status = 'deleted' where id = ?").run(card),
  );
  h.end(workerId, 'Done');
  expect(h.worker(workerId).state).toBe('finished');
});
