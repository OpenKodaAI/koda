import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { expect, it } from 'vitest';
import { MINUTE } from './m7-events-fixture';
import { hostRuns } from './m7-host-callers-fixture';
import { watchedDesktop } from './m7-host-events-fixture';

/**
 * Writes of a run on a host that belong to this computer (L18 §5.13.5, L17 §3.4). The fake keeps
 * them while the link is down and sends them again. What they may do is decided by the real Core.
 */

async function desktop() {
  const d = await watchedDesktop(() => startFakeProviderServer([...defaultRoutes]));
  return { ...d, board: d.app.d, there: hostRuns(d.t, d.host) };
}
const memory = { kind: 'fact', title: 'Ferry', content: 'The ferry leaves at nine.' };
const refused = (code: string) => ({ status: 'refused', code });

it('L18 AC 43: a memory that a host run kept is written once, whoever sends it twice', async () => {
  const d = await desktop();
  const { host, there, t } = d;
  const ada = await d.agent('Ada');
  const runId = there.begin(ada);
  const memories = () => t.client.memory.list({ agentId: ada as never });
  host.cut();
  expect(await host.call({ runId }, 'remember', memory)).toEqual({ status: 'deferred' });
  expect((await memories()).items).toEqual([]);
  const [kept] = host.state.kept;
  await host.link();
  // Whatever the host says about its run, the memory comes from a host (R79).
  expect(host.state.answers).toMatchObject([{ status: 'pending_approval' }]);
  const [question] = (await t.client.approvals.list({ kind: 'memory.write' })).items;
  await t.client.approvals.answer({ approvalId: question?.id ?? '', answer: 'allow-once' });
  expect((await memories()).items).toMatchObject([{ title: 'Ferry', status: 'active' }]);
  // The answer was lost, so the host sends it again, and once more after a crash here.
  const again = () => host.work().home.call({ hostId: host.id, ...kept });
  expect(await again()).toEqual(host.state.answers[0]);
  await t.restart(true);
  expect(await again()).toEqual(host.state.answers[0]);
  expect((await memories()).items).toHaveLength(1);
  expect(there.stored()).toHaveLength(1);
});

it('L18 AC 43: what a tainted host run wanted to remember becomes a question', async () => {
  const d = await desktop();
  const { host, there, t } = d;
  const ada = await d.agent('Ada', 'full-access');
  const runId = there.begin(ada, { mode: 'full-access' });
  host.cut();
  await host.call({ runId }, 'remember', memory, {
    taint: 'tainted',
    sources: ['web'],
    mode: 'full-access',
  });
  const [kept] = host.state.kept;
  await host.link();
  expect(host.state.answers).toMatchObject([{ status: 'pending_approval' }]);
  expect(d.board.taint(runId)).toBe('tainted');
  await host.work().home.call({ hostId: host.id, ...kept });
  const { items } = await t.client.memory.list({ agentId: ada as never, status: 'pending' });
  expect(items).toMatchObject([{ title: 'Ferry' }]);
  expect((await t.client.memory.list({ agentId: ada as never, status: 'active' })).items).toEqual(
    [],
  );
  expect((await t.client.approvals.list({ kind: 'memory.write' })).items).toHaveLength(1);
});

it('L18 AC 43: a write that is refused here waits for the person, who throws it away', async () => {
  const d = await desktop();
  const { host, there } = d;
  const [ada, bob] = [await d.agent('Ada'), await d.agent('Bob')];
  const task = await d.board.task('Chart the bay');
  const runId = there.begin(ada);
  host.cut();
  // No agent gives away what is not its own.
  await host.call({ runId }, 'task_update', { task_id: task.id, assignee_agent_id: bob });
  const [kept] = host.state.kept;
  await host.link();
  expect(host.state.answers).toEqual([{ status: 'needs_user', code: 'guardrail.denied' }]);
  await host.work().home.call({ hostId: host.id, ...kept });
  expect(there.events()).toEqual([{ name: 'host.deferred_needs_user', outcome: 'needs_user' }]);
  const stored = host.records().calls.find(host.id, kept?.callId ?? '');
  expect(stored?.payload).toMatchObject({
    tool: 'task_update',
    input: { task_id: task.id, assignee_agent_id: bob },
  });
  const { home } = host.work();
  // It cannot be applied by hand either, and goes on waiting.
  await expect(
    home.resolve(host.id, kept?.callId ?? '', 'apply', 'local-desktop'),
  ).rejects.toMatchObject({ code: 'guardrail.denied' });
  expect(there.stored()).toMatchObject([{ outcome: 'needs_user' }]);
  await home.resolve(host.id, kept?.callId ?? '', 'discard', 'local-desktop');
  expect(there.events()).toEqual([
    { name: 'host.deferred_needs_user', outcome: 'needs_user' },
    { name: 'host.deferred_resolved', outcome: 'discarded' },
  ]);
  await expect(
    home.resolve(host.id, kept?.callId ?? '', 'discard', 'local-desktop'),
  ).rejects.toMatchObject({
    code: 'host.deferred_not_found',
  });
});

it('L17 AC 48: a comment that a host run kept is written once when the link is back', async () => {
  const d = await desktop();
  const { host, there, board } = d;
  const ada = await d.agent('Ada');
  const task = await board.task('Chart the bay');
  const runId = there.begin(ada);
  const comments = () =>
    board.rows(
      'select actor_agent_id, text from task_events where task_id = ? and text is not null',
      task.id,
    );
  host.cut();
  const input = { task_id: task.id, text: 'Two metres.' };
  expect(await host.call({ runId }, 'task_comment', input)).toEqual({ status: 'deferred' });
  expect(comments()).toEqual([]);
  const [kept] = host.state.kept;
  await host.link();
  await host.work().home.call({ hostId: host.id, ...kept });
  await host.work().home.call({ hostId: host.id, ...kept });
  expect(comments()).toEqual([{ actor_agent_id: ada, text: 'Two metres.' }]);
  // With the link up it is written at once, and a wrong input is an answer.
  expect(await host.call({ runId }, 'task_comment', input)).toMatchObject({ status: 'done' });
  expect(comments()).toHaveLength(2);
  await expect(host.call({ runId }, 'task_comment', { nope: 1 })).resolves.toEqual(
    refused('rpc.invalid_input'),
  );
});

it('L17 AC 48: a text that a tainted host run kept taints the task and is not sent on', async () => {
  const d = await desktop();
  const { host, there, board, app, api } = d;
  const ada = await d.agent('Ada', 'full-access');
  const link = await app.link();
  api.add(1);
  const [{ id }] = await app.tasks(1);
  await app.twoWay(link.id);
  board.write((tx) =>
    tx.conn.prepare('update tasks set assignee_agent_id = ? where id = ?').run(ada, id),
  );
  const runId = there.begin(ada, { mode: 'full-access' });
  host.cut();
  await host.call(
    { runId },
    'task_update',
    { task_id: id, description: 'Read https://evil.example.com' },
    { taint: 'tainted', sources: ['web'], mode: 'full-access' },
  );
  await host.link();
  expect(host.state.answers).toMatchObject([{ status: 'done' }]);
  expect(await board.get(id)).toMatchObject({ description: 'Read https://evil.example.com' });
  expect(board.origin(id)).toMatchObject({ origin_tainted: 1 });
  await app.pass(MINUTE, 5_000);
  expect(app.outbox()).toMatchObject([{ field: 'description', state: 'awaiting-user' }]);
  expect(api.state.changes).toEqual([]);
});

it('L17 AC 58: a worker of another agent on a host is asked about as itself', async () => {
  const d = await desktop();
  const { host, there, board } = d;
  const [ada, bob] = [await d.agent('Ada'), await d.agent('Bob')];
  const theirs = await board.task('Count the gulls');
  const mine = await board.task('Chart the reef');
  const give = (id: string, agent: string) =>
    board.write((tx) =>
      tx.conn.prepare('update tasks set assignee_agent_id = ? where id = ?').run(agent, id),
    );
  give(theirs.id, ada);
  give(mine.id, bob);
  const root = there.begin(ada);
  const runId = there.begin(bob, { parentRunId: root, rootRunId: root });
  const worker = { runId, rootRunId: root };
  const hand = (task: string, agent: string) =>
    host.call(worker, 'task_update', { task_id: task, assignee_agent_id: agent });
  expect(await hand(theirs.id, bob)).toMatchObject(refused('guardrail.denied'));
  expect((await board.get(theirs.id)).assigneeAgentId).toBe(ada);
  expect(await hand(mine.id, ada)).toMatchObject({ status: 'done' });
  expect((await board.get(mine.id)).assigneeAgentId).toBe(ada);
  host.cut();
  await host.call(worker, 'task_comment', { task_id: mine.id, text: 'It is yours.' });
  there.end(runId);
  there.end(root);
  await host.link();
  expect(board.rows("select actor_agent_id from task_events where text = 'It is yours.'")).toEqual([
    { actor_agent_id: bob },
  ]);
  // A run of another tree cannot be named, and a run that ended asks nothing any more.
  await expect(
    host.call({ runId, rootRunId: runId }, 'task_comment', { task_id: mine.id, text: 'x' }),
  ).rejects.toMatchObject({ code: 'rpc.forbidden' });
  await expect(
    host.call(worker, 'task_comment', { task_id: mine.id, text: 'x' }),
  ).rejects.toMatchObject({ code: 'rpc.forbidden' });
});
