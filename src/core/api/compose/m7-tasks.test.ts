import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture, turn, type Desktop } from './m4-fixture';
import { ask, call, done } from './m4-proposal-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

const moves = (t: Desktop, taskId: string) =>
  t.db
    .prepare(
      `select via, dedup_key as key from task_events
        where task_id = ? and via is not null order by rowid`,
    )
    .all(taskId);

it('L17 AC 1: three clients at once get the next keys, and a key does not come back', async () => {
  const t = await desktop();
  const create = async (title: string) => (await t.client.tasks.create({ title })).value;
  const made = await Promise.all(['a', 'b', 'c'].map((title) => create(title)));
  expect(made.map((task) => task.key).sort()).toEqual(['KODA-1', 'KODA-2', 'KODA-3']);
  t.db.prepare('delete from tasks where key_n = 3').run();
  await t.restart();
  expect((await create('d')).key).toBe('KODA-4');
});

it('L17 AC 23: a rule that a crash cut off is applied once after the restart', async () => {
  const t = await desktop();
  const { conversationId } = await t.chat();
  const { id: taskId } = (await t.client.tasks.create({ title: 'a' })).value;
  await t.client.workflow.setRule({ trigger: 'agent-finished', stateId: 'in-review' });
  // Links the next run to the task, as starting it from the task does. The second trigger refuses
  // what a rule writes, so the Core dies before the rules of `run.started` and `run.completed`.
  // Both are gone with the connection.
  t.db.exec(`
    create temp trigger link after insert on main.runs begin
      insert into task_runs (run_id, task_id, agent_id, conversation_id, started_by, started_at)
      values (new.id, '${taskId}', new.agent_id, new.conversation_id, 'local-desktop', 0);
    end;
    create temp trigger crash before insert on main.task_events when new.via is not null begin
      select raise(abort, 'crash');
    end;`);
  const runId = await ask(t, conversationId, [done]);
  expect(
    t.db
      .prepare("select count(*) from events where name = 'run.completed' and payload like ?")
      .pluck()
      .get(`%${runId}%`),
  ).toBe(1);
  expect(await t.client.tasks.get({ id: taskId })).toMatchObject({ stateId: 'planned' });

  await t.restart(true);
  expect(await t.client.tasks.get({ id: taskId })).toMatchObject({
    stateId: 'in-review',
    status: 'in-review',
    version: 3,
  });
  await t.restart(true);
  expect(moves(t, taskId)).toEqual([
    { via: 'agent-started', key: `run:${runId}` },
    { via: 'agent-finished', key: `run:${runId}` },
  ]);
  expect(await t.client.tasks.get({ id: taskId })).toMatchObject({ version: 3 });
});

it('an agent works on the board through its tools and starts no run', async () => {
  const t = await desktop();
  const { agent, conversationId } = await t.chat('Rune', 'auto-edit');
  const runId = await ask(t, conversationId, [
    turn([call('task_create', { title: 'From Rune', assignee_agent_id: agent.id })]),
    turn([call('task_list', {})]),
    done,
  ]);
  const { items } = await t.client.tasks.list({});
  expect(items).toMatchObject([{ title: 'From Rune', assigneeAgentId: agent.id, key: 'KODA-1' }]);
  expect(
    t.db
      .prepare(
        `select origin_source, origin_run_id, origin_tainted, origin_mode_cap, chain_depth
           from tasks`,
      )
      .get(),
  ).toEqual({
    origin_source: 'agent',
    origin_run_id: runId,
    origin_tainted: 0,
    origin_mode_cap: 'auto-edit',
    chain_depth: 1,
  });
  expect(t.db.prepare('select count(*) from runs').pluck().get()).toBe(1);
  const messages = await t.client.messages.list({ conversationId });
  expect(messages.items.flatMap((message) => message.blocks)).toContainEqual(
    expect.objectContaining({ type: 'task', taskId: items[0]?.id }),
  );
});

it('L17 §3.2: a task that cannot start or stop says why', async () => {
  const t = await desktop();
  const { id } = (await t.client.tasks.create({ title: 'a' })).value;
  await expect(t.client.tasks.start({ id })).rejects.toMatchObject({ code: 'tasks.no_assignee' });
  await expect(t.client.tasks.stop({ id })).rejects.toMatchObject({ code: 'tasks.not_running' });
  await expect(t.client.tasks.createBranch({ id })).rejects.toMatchObject({
    code: 'tasks.repo_required',
  });
  expect(t.db.prepare('select count(*) from runs').pluck().get()).toBe(0);
  expect(await t.client.workflow.get({})).toMatchObject({ rules: { length: 13 } });
});

it('L10 AC 13: a finished task counts once, for the agent that had it at the end', async () => {
  const t = await desktop();
  const [ada, bob] = [(await t.chat('Ada')).agent, (await t.chat('Bob')).agent];
  const create = async (title: string, assigneeAgentId = ada.id) =>
    (await t.client.tasks.create({ title, assigneeAgentId })).value.id;
  type Id = Awaited<ReturnType<typeof create>>;
  const move = (id: Id, stateId: string) => t.client.tasks.move({ id, stateId, beforeId: null });
  const give = (id: Id, assigneeAgentId: typeof ada.id | null) =>
    t.client.tasks.update({ id, patch: { assigneeAgentId } });
  const stats = async (agent: typeof ada) => (await t.client.agents.get({ id: agent.id })).stats;
  expect((await stats(ada))?.tasksDone).toBe(0);
  const old = await create('Before the window');
  await move(old, 'done');
  t.db.prepare('update task_events set at = at - ?').run(7 * 86_400_000);
  const twice = await create('Done, opened, done');
  await move(twice, 'done');
  await move(twice, 'planned');
  await move(twice, 'done');
  // Who has it afterwards does not matter, who had it at an earlier move does not either.
  await give(twice, bob.id);
  const handed = await create('Finished by Bob in the end');
  await move(handed, 'done');
  await move(handed, 'planned');
  await give(handed, bob.id);
  await move(handed, 'done');
  await move(await create('Dropped'), 'cancelled');
  expect(await stats(ada)).toEqual({ messages: 0, tasksDone: 1 });
  expect((await stats(bob))?.tasksDone).toBe(1);
});
