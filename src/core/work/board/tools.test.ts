import { afterEach, beforeEach, expect, it } from 'vitest';
import type { TaskIdSchema } from '@koda/contracts/entities/tasks';
import type * as z from 'zod';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import type { ToolCtx } from '../../tools';
import type { RunFacts } from './index';
import { boardFixture, USER, type BoardFixture } from './testing';

type TaskId = z.output<typeof TaskIdSchema>;

let t: MigratedTestDb;
let b: BoardFixture;
let nova: `agt_${string}`;
let ana: `agt_${string}`;
beforeEach(() => {
  t = migratedTestDb();
  b = boardFixture(t);
  nova = b.agent('Nova');
  ana = b.agent('Ana');
});
afterEach(() => t.close());

const attempt = async (fn: () => unknown) => fn();
const code = (error: string) => expect.objectContaining({ code: error });
const tools = () => b.board.tools as Required<BoardFixture['board']['tools']>;
/** The board reads only the run of a call. */
const call = (run: RunFacts) => ({ runId: run.runId }) as unknown as ToolCtx;
const create = async (title: string, more: object = {}): Promise<TaskId> =>
  (await b.tasks.create({ title, ...more }, USER)).value.id;
const made = async (run: RunFacts, more: object = {}) =>
  (await tools().task_create.execute({ title: 'made', ...more }, call(run))).output as {
    task_id: TaskId;
    key: string;
  };

it('task_create writes a task that carries what the run was allowed to do', async () => {
  const run = b.run({ agentId: nova, tainted: true, mode: 'auto-edit' });
  const result = await tools().task_create.execute(
    { title: 'made', assignee_agent_id: ana, labels: ['a'], due_at: '2027-01-02T00:00:00Z' },
    call(run),
  );
  const { task_id: taskId } = result.output as { task_id: TaskId };
  expect(result).toEqual({
    output: { task_id: taskId, key: 'KODA-1' },
    blocks: [{ type: 'task', taskId }],
  });
  expect(b.row(taskId)).toMatchObject({
    assignee_agent_id: ana,
    origin_source: 'agent',
    origin_run_id: run.runId,
    origin_root_run_id: run.rootRunId,
    origin_tainted: 1,
    origin_mode_cap: 'auto-edit',
    chain_depth: 1,
  });
  expect(b.stored('task.assigned')).toMatchObject([
    { principal: `agent:${nova}`, payload: { startsRun: false, actor: { kind: 'agent' } } },
  ]);
});

it('L17 §5.13: a user edit leaves the provenance an agent wrote', async () => {
  const { task_id: taskId } = await made(b.run({ agentId: nova, tainted: true }));
  await b.tasks.update({ id: taskId, patch: { title: 'mine', description: 'mine' } }, USER);
  expect(b.row(taskId)).toMatchObject({ origin_source: 'agent', origin_tainted: 1 });
});

it('a run creates 20 tasks and none past the chain limit', async () => {
  const run = b.run({ agentId: nova });
  b.created.set(run.runId, 19);
  await made(run);
  b.created.set(run.runId, 20);
  await expect(attempt(() => made(run))).rejects.toEqual(code('guardrail.denied'));
  await made(b.run({ agentId: nova, chainDepth: 1 }));
  await expect(attempt(() => made(b.run({ agentId: nova, chainDepth: 2 })))).rejects.toEqual(
    code('tasks.chain_limit'),
  );
  expect((await b.tasks.counts({}, USER)).open).toBe(2);
});

it('an agent assigns only its own task or the one it routes', async () => {
  const [own, other] = [await create('own', { assigneeAgentId: nova }), await create('other')];
  const update = (run: RunFacts, task_id: TaskId) =>
    attempt(() => tools().task_update.execute({ task_id, assignee_agent_id: ana }, call(run)));
  const run = b.run({ agentId: nova });
  await expect(update(run, other)).rejects.toEqual(code('guardrail.denied'));
  await update(run, own);
  expect(b.row(own)).toMatchObject({ assignee_agent_id: ana, origin_source: 'agent' });
  const lead = b.run({ agentId: nova, routesTaskId: other, tainted: true });
  await expect(update(lead, own)).rejects.toEqual(code('guardrail.denied'));
  await update(lead, other);
  expect(b.row(other)).toMatchObject({
    assignee_agent_id: ana,
    origin_source: 'owner',
    origin_tainted: 0,
  });
  const gone = b.agent('Gone', true);
  await expect(
    attempt(() =>
      tools().task_update.execute(
        { task_id: other, assignee_agent_id: gone },
        call(b.run({ agentId: ana })),
      ),
    ),
  ).rejects.toEqual(code('agent.archived'));
});

it('needs-you and its reason come together', async () => {
  const taskId = await create('a');
  const run = call(b.run({ agentId: nova }));
  const update = (input: object) =>
    attempt(() => tools().task_update.execute({ task_id: taskId, ...input }, run));
  await expect(update({ state_id: 'needs-you' })).rejects.toEqual(code('guardrail.denied'));
  await expect(update({ waiting_reason: 'x' })).rejects.toEqual(code('guardrail.denied'));
  await expect(update({ state_id: 'done', waiting_reason: 'x' })).rejects.toEqual(
    code('guardrail.denied'),
  );
  expect(b.row(taskId)).toMatchObject({ version: 1 });
  await update({ state_id: 'needs-you', waiting_reason: 'Which colour?' });
  expect(b.row(taskId)).toMatchObject({
    state_id: 'needs-you',
    waiting_reason: 'Which colour?',
    pre_wait_state_id: 'planned',
  });
});

it('subtasks replace the list and keep the ids they name', async () => {
  const taskId = await create('a');
  await b.tasks.addSubtask({ id: taskId, title: 'one' }, USER);
  await b.tasks.addSubtask({ id: taskId, title: 'two' }, USER);
  const before = (await b.tasks.get({ id: taskId }, USER)).subtasks;
  const run = call(b.run({ agentId: nova }));
  await tools().task_update.execute(
    {
      task_id: taskId,
      subtasks: [
        { title: 'new', done: false },
        { id: before[0]?.id, title: 'uno', done: true },
      ],
    },
    run,
  );
  const after = (await b.tasks.get({ id: taskId }, USER)).subtasks;
  expect(after.map(({ title, done }) => [title, done])).toEqual([
    ['new', false],
    ['uno', true],
  ]);
  expect(after[1]?.id).toBe(before[0]?.id);
  expect(b.row(taskId)).toMatchObject({ version: 4 });
  await expect(
    attempt(() =>
      tools().task_update.execute(
        { task_id: taskId, subtasks: [{ id: before[1]?.id, title: 'x', done: true }] },
        run,
      ),
    ),
  ).rejects.toEqual(code('rpc.not_found'));
});

it('a comment of an agent names nobody, and its taint reaches the reader', async () => {
  const taskId = await create('a');
  const read = async () => tools().task_get.execute({ task_id: taskId }, call(clean));
  const clean = b.run({ agentId: nova });
  expect((await read()).untrusted).toBeNull();
  await tools().task_comment.execute({ task_id: taskId, text: '@Ana look' }, call(clean));
  expect(b.stored('task.commented').at(-1)?.payload).toMatchObject({ mentions: [] });
  expect((await read()).untrusted).toBeNull();
  await tools().task_comment.execute(
    { task_id: taskId, text: 'from the web' },
    call(b.run({ agentId: nova, tainted: true })),
  );
  const result = await read();
  expect(result.untrusted).toMatchObject({ source: 'task_get' });
  expect(result.output).toMatchObject({
    task_id: taskId,
    history: expect.arrayContaining([
      expect.objectContaining({ code: '::comment', text: 'from the web' }),
    ]) as unknown,
  });
});

it('task_list pages 50 tasks without their description', async () => {
  for (let i = 0; i < 51; i += 1) await create(`t${i.toString()}`, { description: 'long' });
  const run = call(b.run({ agentId: nova }));
  const first = await tools().task_list.execute({}, run);
  const page = first.output as { tasks: object[]; next_cursor: string };
  expect(page.tasks).toHaveLength(50);
  expect(page.tasks[0]).not.toHaveProperty('description');
  const rest = await tools().task_list.execute({ cursor: page.next_cursor }, run);
  expect(rest).toMatchObject({ output: { tasks: [{ title: 't0' }], next_cursor: null } });
  const found = await tools().task_list.execute({ filter: { query: 'KODA-51' } }, run);
  expect(found).toMatchObject({ output: { tasks: [{ title: 't50' }] }, untrusted: null });
});

it('a tool call without a run is refused', async () => {
  await expect(
    attempt(() =>
      tools().task_create.execute({ title: 'x' }, { runId: 'run_x' } as unknown as ToolCtx),
    ),
  ).rejects.toEqual(code('tool.unavailable'));
});
