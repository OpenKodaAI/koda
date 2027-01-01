import { afterEach, beforeEach, expect, it } from 'vitest';
import type { TaskStatus, WorkflowTrigger } from '@koda/contracts/entities/workflow';
import { migratedTestDb, seedToolRun } from '../../db/testing';
import { at, BRANCH, forgeDesk, USER } from './m7-task-forge-fixture';

let d: ReturnType<typeof forgeDesk>;
beforeEach(() => {
  const t = migratedTestDb();
  d = forgeDesk(t, seedToolRun(t).agentId);
});
afterEach(() => {
  expect(d.failures).toEqual([]);
});

it('L17 AC 16: a pull request of the user links by its title, and its checks show', async () => {
  const task = await d.task('Chart the reef');
  await d.workflow.setRule({ trigger: 'checks-failed', stateId: 'backlog' }, USER);
  d.pull(3, { title: 'Fix KODA-1 tap', user: { login: 'Bob' } });
  await d.poll('pulls');
  expect((await d.get(task.id)).development?.pull).toMatchObject({
    repo: 'org/project',
    number: 3,
    stage: 'open',
    checks: 'none',
    additions: 4,
    deletions: 1,
    href: `/code/${d.f.repoId}/pulls/3`,
  });
  expect((await d.get(task.id)).repoId).toBe(d.f.repoId);
  d.vendor.check = 'running';
  await d.poll('checks');
  expect((await d.get(task.id)).development?.pull?.checks).toBe('running');
  d.vendor.check = 'failure';
  await d.poll('checks');
  await d.poll('checks');
  expect((await d.get(task.id)).development?.pull?.checks).toBe('failing');
  expect((await d.get(task.id)).status).toBe('backlog');
  const failures = () => d.moves(task.id).filter((move) => move.via === 'checks-failed');
  expect(failures()).toEqual([
    { via: 'checks-failed', key: `pr:${d.f.repoId}#3:checks:${d.sha(3)}` },
  ]);
  // A new head can fail again.
  await d.tasks.move({ id: task.id, stateId: 'planned', beforeId: null }, USER);
  d.pull(3, d.head(3, 'topic-3', 9));
  await d.poll('checks');
  expect(failures()).toHaveLength(2);
});

it('L17 AC 16: the branch wins over the title, and a number inside a word is no key', async () => {
  const [one, two] = [await d.task('One'), await d.task('Two')];
  d.pull(3, { title: 'KODA-2', body: 'koda-2', ...d.head(3, 'x/koda-1-one') });
  d.pull(4, { title: 'mykoda-1 koda-12 koda-1x', body: `${'x'.repeat(5_000)} koda-1` });
  await d.poll('pulls');
  expect((await d.get(one.id)).development?.pull?.number).toBe(3);
  expect((await d.get(two.id)).development).toBeUndefined();
  expect(d.suggestions()).toHaveLength(1);
});

it('L17 AC 26: a pull request of somebody else is a question until the user accepts', async () => {
  const task = await d.task('Chart the reef');
  d.pull(3, { title: 'Solve koda-1', user: { login: 'mallory' } });
  await d.poll('pulls');
  const [suggestion, ...more] = d.suggestions();
  expect(more).toEqual([]);
  expect(suggestion).toMatchObject({ task_id: task.id, ref: '3', state: 'pending' });
  expect(d.moves(task.id)).toEqual([]);
  const read = await d.get(task.id);
  expect(read.development).toBeUndefined();
  expect(read.status).toBe('planned');
  await d.tasks.acceptLinkSuggestion({ id: task.id, suggestionId: suggestion?.id ?? '' }, USER);
  expect((await d.get(task.id)).development?.pull?.number).toBe(3);
  expect(d.moves(task.id)).toEqual([]);
  // From here on it is a link like any other.
  d.pull(3, { state: 'closed', merged_at: at });
  await d.poll('pulls');
  expect(d.moves(task.id)).toMatchObject([{ via: 'pr-merged' }]);
});

it('L17 AC 26: a fork with the branch name of the task and the login of the user only asks', async () => {
  const task = await d.task('Chart the reef');
  d.branch(BRANCH);
  expect((await d.get(task.id)).development?.branch).toMatchObject({ name: BRANCH });
  d.pull(3, d.head(3, BRANCH, 3, true));
  await d.poll('pulls');
  expect(d.suggestions().map((row) => [row.ref, row.state])).toEqual([
    [BRANCH, 'accepted'],
    ['3', 'pending'],
  ]);
  expect((await d.get(task.id)).development?.pull).toBeUndefined();
  const id = d.suggestions()[1]?.id ?? '';
  await d.tasks.dismissLinkSuggestion({ id: task.id, suggestionId: id }, USER);
  d.pull(3, { title: 'koda-1 again' });
  await d.poll('pulls');
  expect(d.suggestions()[1]?.state).toBe('dismissed');
});

it('L17 §5.5: a task keeps the twenty newest questions', async () => {
  await d.task('Chart the reef');
  for (let n = 1; n <= 22; n += 1) {
    d.f.clock.advance(1_000);
    d.pull(n, { title: 'koda-1', user: { login: 'mallory' } });
    await d.poll('pulls');
  }
  const refs = d.suggestions().map((row) => Number(row.ref));
  expect(refs).toEqual(Array.from({ length: 20 }, (_, n) => n + 3));
});

it('L17 AC 27: the task closes with the last open pull request', async () => {
  const task = await d.task('Chart the reef');
  d.pull(3, d.head(3, BRANCH));
  d.pull(4, { title: 'koda-1 second try' });
  await d.poll('pulls');
  expect((await d.get(task.id)).development?.pull?.number).toBe(4);
  d.pull(4, { state: 'closed' });
  await d.poll('pulls');
  expect(d.moves(task.id).map((move) => move.via)).not.toContain('pr-closed');
  expect((await d.get(task.id)).status).toBe('in-review');
  expect((await d.get(task.id)).development?.pull?.number).toBe(3);
  d.pull(3, { state: 'closed' });
  await d.poll('pulls');
  expect(d.moves(task.id).at(-1)?.via).toBe('pr-closed');
  expect((await d.get(task.id)).status).toBe('cancelled');
});

it('L17 AC 5: every event of a branch and its pull request moves the task once', async () => {
  const task = await d.task('Chart the reef', 'backlog');
  const states: TaskStatus[] = ['planned', 'in-progress'];
  const triggers: WorkflowTrigger[] = [
    'branch-created',
    'pr-draft',
    'pr-opened',
    'review-requested',
    'changes-requested',
    'pr-approved',
    'checks-failed',
    'pr-merged',
  ];
  for (const [n, trigger] of triggers.entries())
    await d.workflow.setRule({ trigger, stateId: states[n % 2] ?? null }, USER);
  const review = (id: number, state: string) => {
    d.vendor.reviews.push({
      id,
      state,
      user: { login: 'carol' },
      body: '',
      submitted_at: at,
    });
    d.pull(3);
  };
  const steps: [WorkflowTrigger, () => void, 'pulls' | 'checks'][] = [
    ['branch-created', () => d.branch(BRANCH), 'pulls'],
    ['pr-draft', () => d.pull(3, { draft: true, ...d.head(3, BRANCH) }), 'pulls'],
    ['pr-opened', () => d.pull(3, { draft: false }), 'pulls'],
    ['review-requested', () => d.pull(3, { requested_reviewers: [{ login: 'carol' }] }), 'pulls'],
    ['changes-requested', () => review(1, 'CHANGES_REQUESTED'), 'checks'],
    ['pr-approved', () => review(2, 'APPROVED'), 'checks'],
    ['checks-failed', () => (d.vendor.check = 'failure'), 'checks'],
    ['pr-merged', () => d.pull(3, { state: 'closed', merged_at: at }), 'pulls'],
  ];
  for (const [n, [trigger, change, resource]] of steps.entries()) {
    change();
    await d.poll(resource);
    const read = await d.get(task.id);
    expect.soft([trigger, read.status]).toEqual([trigger, states[n % 2]]);
    expect.soft(d.moves(task.id).map((move) => move.via)).toEqual(triggers.slice(0, n + 1));
    // The same change again, with another number of its event.
    d.f.db.conn
      .prepare(
        `insert into events (id, name, at, principal, payload, audit, entity_kind, entity_id)
         select id || 'x', name, at, principal, payload, audit, 'copy', entity_id
           from events where name glob 'pr.*' or name glob 'git.*' or name glob 'checks.*'
           order by seq desc limit 1`,
      )
      .run();
    d.events.drain();
    expect.soft(d.moves(task.id)).toHaveLength(n + 1);
  }
});

it('a branch of a worktree that was made for a task links without a key', async () => {
  const task = await d.task('Chart the reef');
  const tree = d.f.ids.next('wtr');
  d.f.db.conn
    .prepare(
      `insert into worktrees (id, repo_id, name, path, branch, base_branch, base_sha, origin_kind,
         task_id, state, created_at, updated_at)
       values (?, ?, 'reef', '/reef', 'spike', 'main', ?, 'ref', ?, 'ready', 0, 0)`,
    )
    .run(tree, d.f.repoId, d.sha(1), task.id);
  d.branch('spike', tree);
  d.pull(3, d.head(3, 'spike'));
  await d.poll('pulls');
  expect((await d.get(task.id)).development).toMatchObject({
    branch: { name: 'spike', commits: 1 },
    pull: { number: 3 },
  });
});

it('L17 §3.2: a rebuild finds the same links again and moves nothing', async () => {
  const task = await d.task('Chart the reef');
  d.pull(3, d.head(3, BRANCH));
  await d.poll('pulls');
  const before = await d.get(task.id);
  d.f.db.conn.exec('delete from task_development; delete from task_link_suggestions');
  expect((await d.get(task.id)).development).toBeUndefined();
  await d.dev.services.rebuildDevelopment?.({}, USER);
  const after = await d.get(task.id);
  expect(after.development).toEqual(before.development);
  expect(after.status).toBe(before.status);
  expect(d.moves(task.id)).toHaveLength(1);
});

const importIssue = async (number = 7) => {
  d.issue(number);
  d.vendor.notes = [
    { id: 9, body: 'Ask @Nova', created_at: at, user: { login: 'eve' } },
    { id: 10, body: 'Seen too', created_at: at, user: { login: 'dan' } },
  ];
  const answer = await d.dev.services.importIssue?.(
    { repoId: d.f.repoId as `rep_${string}`, number },
    USER,
  );
  if (!answer) throw new Error('no answer');
  return answer.value;
};

it('L17 AC 21: the words of an issue name nobody and start nothing', async () => {
  const task = await importIssue();
  expect(task).toMatchObject({
    title: 'Totals are wrong',
    source: 'github',
    status: 'planned',
    labels: ['bug'],
    repoId: d.f.repoId,
    external: { key: '#7', url: 'https://github.com/org/project/issues/7' },
  });
  expect(task.assigneeAgentId).toBeUndefined();
  const rows = d.f.db.conn
    .prepare(
      `select external_author as author, text, mentions, actor_kind as actor from task_events
        where task_id = ? and code = '::comment' order by rowid`,
    )
    .all(task.id);
  expect(rows).toEqual([
    { author: 'eve', text: 'Ask @Nova', mentions: '[]', actor: 'external' },
    { author: 'dan', text: 'Seen too', mentions: '[]', actor: 'external' },
  ]);
  expect(
    d.f.db.conn
      .prepare('select origin_source, origin_tainted, origin_mode_cap, chain_depth from tasks')
      .all(),
  ).toEqual([
    {
      origin_source: 'owner',
      origin_tainted: 1,
      origin_mode_cap: 'auto-edit',
      chain_depth: 0,
    },
  ]);
  expect(d.started).toEqual([]);
  await expect(importIssue()).rejects.toMatchObject({
    code: 'tasks.already_imported',
    messageRef: { params: { taskId: task.id } },
  });
  expect(d.f.db.conn.prepare('select count(*) from tasks').pluck().get()).toBe(1);
});

it('L17 AC 20: an issue that closes and opens again moves its task and starts nothing', async () => {
  const task = await importIssue();
  await d.tasks.update({ id: task.id, patch: { assigneeAgentId: d.f.agentId as never } }, USER);
  const before = d.started.length;
  const codes = () =>
    d.f.db.conn
      .prepare("select code from task_events where task_id = ? and code glob '::external:*'")
      .pluck()
      .all(task.id);
  d.issue(7, { state: 'closed' });
  await d.poll('issues');
  expect((await d.get(task.id)).status).toBe('done');
  expect(codes()).toEqual(['::external:closed']);
  d.issue(7, { title: 'Totals were wrong', labels: [] });
  await d.poll('issues');
  expect(await d.get(task.id)).toMatchObject({ status: 'done', title: 'Totals were wrong' });
  expect(codes()).toEqual(['::external:closed', '::external:updated']);
  d.issue(7, { state: 'open' });
  await d.poll('issues');
  expect((await d.get(task.id)).status).toBe('planned');
  expect(codes()).toEqual(['::external:closed', '::external:updated', '::external:reopened']);
  expect(d.started).toHaveLength(before);
});

it('L17 AC 20: a task the user closed before stays there when the issue closes', async () => {
  const task = await importIssue();
  await d.tasks.move({ id: task.id, stateId: 'cancelled', beforeId: null }, USER);
  d.issue(7, { state: 'closed' });
  await d.poll('issues');
  expect((await d.get(task.id)).status).toBe('cancelled');
});

it('L17 §5.10.4: a new comment on the issue joins the history once', async () => {
  const task = await importIssue();
  d.vendor.notes.push({ id: 11, body: '@Nova now', created_at: at, user: { login: 'eve' } });
  d.issue(7);
  await d.poll('issues');
  const comments = () =>
    d.f.db.conn
      .prepare("select external_id from task_events where task_id = ? and code = '::comment'")
      .pluck()
      .all(task.id);
  await expect.poll(comments).toEqual(['9', '10', '11']);
  d.issue(7);
  await d.poll('issues');
  await d.poll('issues');
  expect(comments()).toHaveLength(3);
  expect(d.warnings).toEqual([]);
});
