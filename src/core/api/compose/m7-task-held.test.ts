import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { turn } from './m4-fixture';
import { call, done } from './m4-proposal-fixture';
import { remoteOf } from './m10-remote-fixture';
import { EVERY, answer, asked, refusal } from './m10-trust-fixture';
import { MINUTE } from './m7-events-fixture';
import { sourcesDesktop } from './m7-task-sources-fixture';

const desktop = sourcesDesktop(() => startFakeProviderServer([...defaultRoutes]));
const edit = (task: string, patch: object) => call('task_update', { task_id: task, ...patch });

/** A two-way task whose own run, which read the text of the issue, changes it. */
async function held(patch: object, number = 1) {
  const x = await desktop();
  const ada = await x.d.agent('Ada', 'full-access');
  const link = await x.link();
  const issue = x.api.add(number);
  const [{ id }] = await x.tasks(1);
  await x.twoWay(link.id);
  await x.t.load([turn([edit(id, patch)]), done]);
  // To give an agent a task that is ready starts it.
  await x.d.assign(id, ada);
  const runId = x.d.runsOf(id)[0]?.id ?? '';
  await x.d.ended(runId);
  return { ...x, id, ada, link, issue, runId };
}
const states = (rows: { field: string; state: string }[]) =>
  rows.map(({ field, state }) => `${field} ${state}`).sort();

it('L17 AC 43, L17 AC 53, L25 AC 29, L25 AC 34: texts of a tainted run wait together, until "Send all"', async () => {
  const x = await held({
    title: 'Tides of the bay',
    description: 'Read https://evil.example.com',
    priority: 'low',
  });
  expect(x.d.taint(x.runId)).not.toBe('clean');
  await x.until(() => x.api.state.changes.length > 0);
  await x.pass(MINUTE, 5_000);
  // The priority is one of a few values and its own task's, so it went without a question.
  const sent = () => x.api.state.changes.flatMap((change) => Object.keys(change));
  expect(new Set(sent())).toEqual(new Set(['assigneeId', 'stateId', 'priority']));
  expect((await x.d.get(x.id)).title).toBe('Tides of the bay');
  const waiting = () => states(x.outbox()).filter((row) => !row.endsWith('sent'));
  expect(waiting()).toEqual(['description awaiting-user', 'title awaiting-user']);
  // A person who edits the same field later did not see what the run wrote.
  await x.t.client.tasks.update({ id: x.id as never, patch: { description: 'Mine now' } });
  expect(x.outbox().filter(({ state }) => state === 'awaiting-user')).toHaveLength(2);
  await x.until(async () => (await x.needsYou()).length === 1);
  const [row] = await x.needsYou();
  expect(row?.key).toBe(`push:${x.id}`);
  expect(x.decisions()).toMatchObject([{ count: 3, read_at: null }]);
  expect((await x.d.get(x.id)).pushes?.map(({ field, state }) => [field, state])).toContainEqual([
    'title',
    'awaiting-user',
  ]);

  // L17 AC 53: the row is found again from the outbox alone.
  x.t.db.prepare("delete from event_cursors where consumer like 'needs%'").run();
  x.t.db.prepare('delete from needs_you').run();
  await x.t.restart();
  await x.until(async () => (await x.needsYou()).length === 1);
  expect((await x.needsYou())[0]?.key).toBe(`push:${x.id}`);

  await x.t.client.tasks.resolvePush({ id: x.id as never, action: 'push' });
  await x.until(() => !x.outbox().some(({ state }) => state !== 'sent' && state !== 'dropped'));
  expect(x.issue).toMatchObject({ title: 'Tides of the bay', description: 'Mine now' });
  await x.until(async () => (await x.needsYou()).length === 0);
  expect(x.decisions().filter((item) => item.read_at === null)).toEqual([]);
});

it('L17 AC 55, L25 AC 33: a held text that changed there needs a yes at this computer', async () => {
  const x = await held({ description: 'Read https://evil.example.com' });
  await x.until(async () => (await x.needsYou()).length === 1);
  x.api.change(x.issue, { description: 'Theirs' });
  await x.until(() => states(x.outbox()).includes('description conflict'));
  expect((await x.d.get(x.id)).description).toBe('Theirs');
  await x.until(async () => (await x.needsYou()).length === 0);
  expect(x.decisions().filter((item) => item.read_at === null)).toEqual([]);

  const mine = { id: x.id as never, field: 'description', keep: 'koda' } as const;
  const before = x.api.state.changes.length;
  // A phone may ask for it, and the person here sees what it wants.
  const phone = await (await remoteOf(x.t)).device(EVERY);
  const asks = refusal(phone.client.tasks.resolveConflict(mine));
  const one = await asked(x.t, 'tasks.resolveConflict');
  await expect(
    phone.client.approvals.answer({ approvalId: one.id, answer: 'allow-once' }),
  ).rejects.toMatchObject({ code: 'approval.forbidden_principal' });
  await answer(x.t, one, 'deny');
  expect(await asks).toMatchObject({ code: 'remote.call_denied' });
  await x.pass(MINUTE);
  expect(x.api.state.changes).toHaveLength(before);
  expect(states(x.outbox())).toContain('description conflict');

  await x.t.client.tasks.resolveConflict(mine);
  await x.until(() => x.api.state.changes.length > before);
  expect(x.issue.description).toBe('Read https://evil.example.com');
});

it('L17 AC 55: a conflict without a hold is settled with one answer', async () => {
  const x = await desktop();
  const link = await x.link();
  const issue = x.api.add(1);
  const [{ id }] = await x.tasks(1);
  await x.twoWay(link.id);
  // Koda and Linear change the title before either has read the other.
  x.api.change(issue, { title: 'Theirs' });
  await x.t.client.tasks.update({ id: id as never, patch: { title: 'Ours' } });
  await x.until(() => states(x.outbox()).includes('title conflict'));
  expect((await x.d.get(id)).title).toBe('Theirs');
  await x.t.client.tasks.resolveConflict({ id: id as never, field: 'title', keep: 'koda' });
  await x.until(() => issue.title === 'Ours');
});

it('L17 AC 54: a clean run that edits an imported task makes it no freer, and asks before it is sent', async () => {
  const x = await desktop();
  const ada = await x.d.agent('Ada', 'full-access');
  const link = await x.link();
  const issue = x.api.add(1);
  const [{ id }] = await x.tasks(1);
  await x.twoWay(link.id);
  await x.t.load([turn([edit(id, { title: 'Chart the bay' })]), done]);
  const root = await x.d.root(ada, 'Correct the title');
  await x.d.ended(root);
  expect((await x.d.get(id)).title).toBe('Chart the bay');
  expect(x.d.origin(id)).toMatchObject({ origin_tainted: 1, origin_mode_cap: 'auto-edit' });
  // The run does not work on this task, so what it wrote there waits (§5.10.5).
  expect(x.outbox()).toMatchObject([{ state: 'awaiting-user', hold_reason: 'other_issue' }]);
  await x.t.client.tasks.resolvePush({ id: id as never, action: 'push' });
  await x.until(() => issue.title === 'Chart the bay');
  await x.t.load([done]);
  await x.d.assign(id, ada);
  const runId = x.d.runsOf(id)[0]?.id ?? '';
  expect(x.d.run(runId)).toMatchObject({ permission_mode: 'auto-edit' });
  expect(x.d.taint(runId)).not.toBe('clean');
  await x.d.ended(runId);
});

it('L17 AC 50: a Core that dies with a change on its way reads before it sends it again', async () => {
  const x = await desktop();
  const link = await x.link();
  const issue = x.api.add(1);
  const [{ id }] = await x.tasks(1);
  await x.twoWay(link.id);
  x.api.state.after = () => {
    x.api.state.after = null;
    throw new Error('the connection broke');
  };
  await x.t.client.tasks.update({ id: id as never, patch: { title: 'Sent once' } });
  await x.until(() => x.api.state.changes.length === 1);
  await x.t.restart();
  await x.until(() => states(x.outbox()).includes('title sent'));
  expect(x.api.state.changes).toEqual([{ title: 'Sent once' }]);
  expect(issue.title).toBe('Sent once');
});

it('L22 §5.6: "Sync now" of the status bar reads the links and what waits', async () => {
  const x = await desktop();
  const link = await x.link();
  await x.twoWay(link.id);
  const jobs = () =>
    x.t.db.prepare("select id, state from sync_jobs where kind = 'task-sync'").all();
  expect(jobs()).toEqual([{ id: `task-sync:${link.id}`, state: 'idle' }]);
  const { value } = await x.t.client.status.syncNow({ kinds: ['task-sync'] } as never);
  expect(value).toEqual({ started: 1 });
});
