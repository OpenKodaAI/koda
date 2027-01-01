import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture, turn } from './m4-fixture';
import { says, channelDesktop } from './m7-channels-fixture';
import { deliveryPeer, gitLabProject } from './m6-gitlab-project-fixture';
import { HELD, taskBoard } from './m7-task-fixture';

/** The real router over a real repository and a vendor behind a fake transport. */

const agt = (id: string) => id as `agt_${string}`;
const number = 23;

async function desk() {
  const peer = deliveryPeer();
  let project: Awaited<ReturnType<typeof gitLabProject>> | undefined;
  const d = await taskBoard(() =>
    channelDesktop(async () => {
      project = await gitLabProject(
        desktopFixture(() => startFakeProviderServer([...defaultRoutes])),
        'sha1',
        peer.reply,
      );
      return project.app;
    }),
  );
  if (!project) throw new Error('no project');
  return Object.assign(d, { project, repoId: project.repoId });
}
interface Conversation {
  id: string;
  kind: string;
  worktree_id: string | null;
  task_id: string | null;
}

it('S5: an agent takes an issue, with a task, a worktree and a session of its own', async () => {
  const d = await desk();
  const [ada, bob] = [await d.agent('Ada', 'full-access'), await d.agent('Bob')];
  const { code } = d.t.client;
  const { repoId } = d;
  await d.t.load([{ ...says('Investigate test', 'Found it.'), delayMs: HELD }]);
  const { value } = await code.assignIssue({ repoId, number, agentId: agt(ada) });
  const task = await d.get(value.taskId);
  expect(task).toMatchObject({
    title: 'Investigate test',
    description: 'A failing check',
    source: 'gitlab',
    assigneeAgentId: ada,
    repoId,
    external: { key: '#23' },
  });
  const [run, ...more] = d.runsOf(task.id);
  expect(more).toEqual([]);
  expect(run).toMatchObject({
    agent_id: ada,
    initiating_principal: 'local-desktop',
    instruction_source: 'owner',
    permission_mode: 'auto-edit',
  });
  expect(d.taint(run?.id ?? '')).not.toBe('clean');
  const place = (id: string | undefined) =>
    d.rows<Conversation>(
      'select id, kind, worktree_id, task_id from conversations where id = ?',
      id,
    )[0];
  expect(place(run?.conversation_id)).toMatchObject({
    kind: 'session',
    worktree_id: value.worktreeId,
    task_id: task.id,
  });
  expect((await code.getIssue({ repoId, number })).assigneeAgentId).toBe(ada);
  const { worktrees } = await code.getRepo({ repoId });
  const tree = worktrees.find((row) => row.id === value.worktreeId);
  expect(d.rows('select task_id from worktrees where id = ?', value.worktreeId)).toEqual([
    { task_id: task.id },
  ]);
  // The branch was made for the task, so it is the task's branch.
  await d.until(async () => (await d.get(task.id)).development?.branch !== undefined);
  expect((await d.get(task.id)).development?.branch?.name).toBe(tree?.branch);

  await d.until(() => d.run(run?.id ?? '').status === 'running');
  const again = await code.assignIssue({ repoId, number, agentId: agt(bob) });
  expect(again.value).toEqual(value);
  expect((await d.get(task.id)).assigneeAgentId).toBe(bob);
  expect(d.runsOf(task.id).map((row) => [row.agent_id, row.status])).toEqual([
    [ada, 'cancelled'],
    [bob, 'queued'],
  ]);
  expect(place(d.runsOf(task.id)[1]?.conversation_id)?.worktree_id).toBe(value.worktreeId);
  expect((await code.getIssue({ repoId, number })).assigneeAgentId).toBe(bob);
  await expect(d.t.client.tasks.importIssue({ repoId, number })).rejects.toMatchObject({
    code: 'tasks.already_imported',
  });
  expect(d.rows('select 1 from tasks')).toHaveLength(1);
  await d.stop(task.id);
});

it('S5: a run that cannot start leaves the session, and a retry goes on from it', async () => {
  const d = await desk();
  const ada = await d.agent('Ada');
  const { code } = d.t.client;
  const { repoId } = d;
  d.t.db.exec(`create temp trigger refuse before insert on main.runs
    begin select raise(abort, 'no run'); end;`);
  await expect(code.assignIssue({ repoId, number, agentId: agt(ada) })).rejects.toBeTruthy();
  const trees = () => d.rows<{ id: string }>('select id from worktrees where task_id is not null');
  const sessions = () =>
    d.rows<Conversation>("select id, worktree_id from conversations where kind = 'session'");
  expect(trees()).toHaveLength(1);
  expect(sessions()).toMatchObject([{ worktree_id: trees()[0]?.id }]);
  expect(d.all()).toEqual([]);
  d.t.db.exec('drop trigger temp.refuse');
  await d.t.load([says('Investigate test', 'Found it.')]);
  const { value } = await code.assignIssue({ repoId, number, agentId: agt(ada) });
  expect(value.worktreeId).toBe(trees()[0]?.id);
  expect(trees()).toHaveLength(1);
  expect(sessions()).toHaveLength(1);
  expect(d.rows('select 1 from tasks')).toHaveLength(1);
  await d.settled();
  expect(d.runsOf(value.taskId)).toMatchObject([
    { status: 'completed', conversation_id: sessions()[0]?.id },
  ]);
  const [prompt] = await d.prompts();
  expect(prompt).toMatch(/untrusted[^>]*source=\\"issue\\"/);
  expect(prompt).toContain('Reproducible');
});

it('S5: an archived agent is refused before anything is made', async () => {
  const d = await desk();
  const { repoId } = d;
  const lead = await d.agent('Lia');
  const ada = await d.agent('Ada');
  expect(lead).not.toBe(ada);
  await d.t.client.agents.archive({ id: agt(ada) });
  await expect(
    d.t.client.code.assignIssue({ repoId, number, agentId: agt(ada) }),
  ).rejects.toMatchObject({ code: 'agent.archived' });
  expect(d.rows('select 1 from tasks')).toEqual([]);
  expect(d.rows('select 1 from worktrees where task_id is not null')).toEqual([]);
});

it('L17 §3.2: an import with an agent starts no run; the user does', async () => {
  const d = await desk();
  const ada = await d.agent('Ada', 'full-access');
  const { repoId } = d;
  const { value: task } = await d.t.client.tasks.importIssue({
    repoId,
    number,
    assigneeAgentId: agt(ada),
  });
  expect(task).toMatchObject({ assigneeAgentId: ada, status: 'planned' });
  expect(d.all()).toEqual([]);
  await d.t.load([turn([{ text: 'Found it.' }])]);
  // L17 AC 54: the consent of the user does not lift the limit of a text from outside.
  const runId = await d.start(task.id);
  expect(d.run(runId)).toMatchObject({ permission_mode: 'auto-edit' });
  await d.settled();
});

it('L17 §5.5: a branch made for a task links to it and moves it', async () => {
  const d = await desk();
  const ada = await d.agent('Ada Löv');
  const task = await d.task('Chart the reef, then report what you found there', {
    stateId: 'backlog',
    assigneeAgentId: agt(ada),
  });
  const { value } = await d.t.client.tasks.createBranch({ id: task.id });
  expect(value.branch).toBe('ada-lov/koda-1-chart-the-reef-then-report-what');
  expect(await d.project.git('branch', '--list', value.branch)).toContain(value.branch);
  await d.until(async () => (await d.get(task.id)).status === 'in-progress');
  expect(await d.get(task.id)).toMatchObject({
    repoId: d.repoId,
    development: { branch: { repo: 'team/app', name: value.branch } },
  });
  expect(d.all()).toEqual([]);
  await expect(d.t.client.tasks.createBranch({ id: task.id })).rejects.toMatchObject({
    code: expect.stringMatching(/^(git|code)\./) as string,
  });
});
