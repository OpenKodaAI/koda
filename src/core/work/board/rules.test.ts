import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  WORKFLOW_TRIGGERS,
  type TaskStatus,
  type WorkflowTrigger,
} from '@koda/contracts/entities/workflow';
import type { EventName, EventPayload } from '@koda/contracts/events';
import { migratedTestDb, projectFixture, seedToolRun, type MigratedTestDb } from '../../db/testing';
import type { TriggerLinks } from './index';
import { boardFixture, USER, type BoardFixture } from './testing';

const HEAD = 'a'.repeat(40);
const BRANCH = 'koda-1-fix';

let t: MigratedTestDb;
let b: BoardFixture;
beforeEach(() => {
  t = migratedTestDb();
  b = boardFixture(t);
  b.events.start();
});
afterEach(() => {
  b.events.stop();
  t.close();
});

const attempt = async (fn: () => unknown) => fn();
const code = (error: string) => expect.objectContaining({ code: error });
const status = (stateId: TaskStatus) => ({ patch: { stateId } });

/** A task with one run, one branch and one pull request linked to it. */
async function linked(stateId: TaskStatus = 'planned') {
  const { id: taskId } = (await b.tasks.create({ title: 'a', stateId }, USER)).value;
  const { runId, sessionId, agentId } = seedToolRun(t);
  const worktreeId = projectFixture(t);
  t.db.write(({ conn }) => {
    conn
      .prepare(
        `insert into task_runs (run_id, task_id, agent_id, conversation_id, started_by, started_at)
         values (?, ?, ?, 'cnv_1', 'local-desktop', 0)`,
      )
      .run(runId, taskId, agentId);
    conn
      .prepare(
        `insert into task_development
           (task_id, repo_id, branch_name, pr_number, pr_stage, pr_head_sha, updated_at)
         select ?, repo_id, ?, 7, 'open', ?, 0 from worktrees where id = ?`,
      )
      .run(taskId, BRANCH, HEAD, worktreeId);
  });
  const repoId = t.db.conn
    .prepare('select repo_id from worktrees where id = ?')
    .pluck()
    .get(worktreeId) as `rep_${string}`;
  return { taskId, runId, sessionId, repoId };
}
type Linked = Awaited<ReturnType<typeof linked>>;

/** What happened outside, and the key the rule keeps for it. */
function source({
  runId,
  sessionId,
  repoId,
}: Linked): Record<WorkflowTrigger, { emit(): void; key: string }> {
  const made = <N extends EventName>(name: N, payload: EventPayload<N>, key: string) => ({
    emit: () => b.emit(name, payload),
    key,
  });
  const run: EventPayload<'run.started'> = { runId, sessionId, trigger: 'task' };
  const pull = {
    repoId,
    number: 7,
    headSha: HEAD,
    createdByKoda: false,
    dedupKey: 'forge',
    authorLogin: 'octo',
  };
  const counts = { additions: null, deletions: null };
  const review = { ...pull, reviewId: 'r1', reviewer: 'ana' };
  const pr = `pr:${repoId}#7`;
  return {
    'agent-started': made('run.started', run, `run:${runId}`),
    'agent-question': made('run.waiting', { ...run, waitSeq: 2 }, `wait:${runId}:2`),
    'agent-finished': made('run.completed', run, `run:${runId}`),
    'agent-failed': made('run.failed', run, `run:${runId}`),
    'branch-created': made(
      'git.branch_created',
      { repoId, branch: BRANCH, createdByKoda: true, dedupKey: 'branch' },
      `branch:${repoId}:${BRANCH}`,
    ),
    'pr-draft': made('pr.opened', { ...pull, ...counts, draft: true }, `${pr}:draft`),
    'pr-opened': made('pr.opened', { ...pull, ...counts, draft: false }, `${pr}:open`),
    'review-requested': made(
      'pr.review_requested',
      { ...pull, reviewer: 'ana' },
      `${pr}:rr:ana:${HEAD}`,
    ),
    'changes-requested': made(
      'pr.review_submitted',
      { ...review, state: 'changes_requested', reviewDecision: 'approved' },
      `review:${repoId}:r1`,
    ),
    'pr-approved': made(
      'pr.review_submitted',
      { ...review, state: 'commented', reviewDecision: 'approved' },
      `${pr}:approved:${HEAD}`,
    ),
    // No number: a commit status names the head it belongs to and nothing else.
    'checks-failed': made(
      'checks.completed',
      { repoId, headSha: HEAD, createdByKoda: false, state: 'failing', dedupKey: 'checks' },
      `${pr}:checks:${HEAD}`,
    ),
    'pr-merged': made('pr.merged', pull, `${pr}:merged`),
    'pr-closed': made('pr.closed', pull, `${pr}:closed`),
  };
}

const rule = (trigger: WorkflowTrigger, stateId: TaskStatus | null) =>
  b.workflow.setRule({ trigger, stateId }, USER);
const moves = (taskId: string) =>
  b.history(taskId).filter((event) => String(event['code']).startsWith('::status:'));

it.each(WORKFLOW_TRIGGERS)('L17 AC 5: %s moves a linked task once', async (trigger) => {
  const at = await linked('backlog');
  const { taskId } = at;
  const { value } = await b.workflow.addState(
    { name: 'Target', category: 'planned', hue: 40 },
    USER,
  );
  const target = value.states.find((state) => state.name === 'Target');
  if (!target) throw new Error('missing');
  await b.workflow.setRule({ trigger, stateId: target.id }, USER);
  const other = (await b.tasks.create({ title: 'not linked' }, USER)).value;
  const { emit, key } = source(at)[trigger];
  emit();
  b.events.drain();
  expect(b.row(taskId)).toMatchObject({ state_id: target.id, status: 'planned', version: 2 });
  const seq = t.db.conn
    .prepare("select max(seq) from events where name not like 'task.%'")
    .pluck()
    .get();
  expect(moves(taskId)).toEqual([
    expect.objectContaining({
      code: `::status:${target.id}`,
      via: trigger,
      dedup_key: key,
      cause_event_seq: seq,
      from_state_id: 'backlog',
      actor_kind: 'system',
    }),
  ]);
  expect(b.stored('task.status_changed').at(-1)).toMatchObject({
    principal: 'system',
    payload: { taskId, via: trigger },
  });

  // The same fact with a new `seq`, after the user put the task elsewhere.
  await b.tasks.update({ id: taskId, ...status('in-review') }, USER);
  emit();
  b.events.drain();
  expect(b.row(taskId)).toMatchObject({ state_id: 'in-review', version: 3 });
  expect(moves(taskId)).toHaveLength(2);
  expect(b.row(other.id)).toMatchObject({ state_id: 'planned', version: 1 });
});

it('the assignee is the actor of a rule', async () => {
  const at = await linked();
  const agentId = b.agent('Nova');
  await b.tasks.update({ id: at.taskId, patch: { assigneeAgentId: agentId } }, USER);
  await rule('agent-finished', 'in-review');
  source(at)['agent-finished'].emit();
  b.events.drain();
  expect(moves(at.taskId)).toMatchObject([{ actor_kind: 'agent', actor_agent_id: agentId }]);
});

it('L17 AC 6: a rule that is off, or that points at the current state, writes nothing', async () => {
  const at = await linked('in-review');
  await rule('agent-finished', 'in-review');
  await rule('pr-opened', null);
  const before = b.row(at.taskId);
  source(at)['agent-finished'].emit();
  source(at)['pr-opened'].emit();
  b.events.drain();
  expect(b.row(at.taskId)).toEqual(before);
  expect(b.history(at.taskId)).toHaveLength(1);
  expect(b.stored('task.status_changed')).toEqual([]);
});

it('L17 AC 7: only a merge moves a cancelled task', async () => {
  const at = await linked('cancelled');
  for (const trigger of WORKFLOW_TRIGGERS) await rule(trigger, 'in-progress');
  const sources = source(at);
  for (const trigger of WORKFLOW_TRIGGERS) if (trigger !== 'pr-merged') sources[trigger].emit();
  b.events.drain();
  expect(moves(at.taskId)).toEqual([]);
  sources['pr-merged'].emit();
  b.events.drain();
  expect(b.row(at.taskId)).toMatchObject({ state_id: 'in-progress' });
  expect(moves(at.taskId)).toMatchObject([{ via: 'pr-merged' }]);
});

it('L17 AC 8: a rule fires no other rule', async () => {
  const at = await linked();
  // Every rule on, each to another state than its neighbours: a chain would show as extra moves.
  const targets: TaskStatus[] = ['backlog', 'in-progress', 'in-review', 'done'];
  for (const [index, trigger] of WORKFLOW_TRIGGERS.entries())
    await rule(trigger, targets[index % targets.length] ?? 'done');
  const seen: unknown[] = [];
  b.board.attachRuns({
    changed({ move, start }) {
      seen.push([move?.cause, start]);
      return false;
    },
    commented: () => undefined,
    linkAccepted: () => undefined,
  });
  source(at)['agent-started'].emit();
  b.events.drain();
  expect(moves(at.taskId)).toHaveLength(1);
  expect(b.stored('task.status_changed')).toHaveLength(1);
  // The run module hears of the move and is told not to start anything.
  expect(seen).toEqual([['rule', false]]);
});

it('a passing check, a plain comment review and an event of another repository move nothing', async () => {
  const at = await linked();
  for (const trigger of WORKFLOW_TRIGGERS) await rule(trigger, 'in-review');
  const pull = {
    repoId: at.repoId,
    number: 7,
    headSha: HEAD,
    createdByKoda: false,
    dedupKey: 'forge',
    authorLogin: 'octo',
  };
  b.emit('checks.completed', {
    repoId: at.repoId,
    number: 7,
    headSha: HEAD,
    createdByKoda: false,
    state: 'passing',
    dedupKey: 'checks',
  });
  b.emit('pr.review_submitted', {
    ...pull,
    state: 'commented',
    reviewDecision: 'review-required',
    reviewId: 'r2',
    reviewer: 'ana',
  });
  b.emit('pr.merged', { ...pull, repoId: t.ids.next('rep') });
  b.emit('pr.merged', { ...pull, number: 8 });
  b.events.drain();
  expect(moves(at.taskId)).toEqual([]);
});

it('a closed pull request moves nothing while another one is open', async () => {
  const { taskId, repoId } = await linked();
  let open = true;
  const links: TriggerLinks = {
    ofRun: () => [],
    ofBranch: () => [],
    ofPull: (_repo, { number }) => [{ taskId, number: number ?? 0 }],
    otherPullOpen: () => open,
  };
  const two = boardFixture(t, { links });
  b.events.stop();
  two.events.start();
  await two.workflow.setRule({ trigger: 'pr-closed', stateId: 'cancelled' }, USER);
  const close = async (number: number) => {
    two.emit('pr.closed', {
      repoId,
      number,
      headSha: HEAD,
      createdByKoda: false,
      dedupKey: `closed-${number.toString()}`,
      authorLogin: 'octo',
    });
    two.events.drain();
  };
  await close(7);
  expect(moves(taskId)).toEqual([]);
  open = false;
  await close(8);
  expect(moves(taskId)).toMatchObject([{ via: 'pr-closed' }]);
  two.events.stop();
});

it('L17 AC 9: a rule can be undone for 10 minutes and not after a later move', async () => {
  const at = await linked('in-progress');
  const { taskId } = at;
  await rule('agent-finished', 'in-review');
  await rule('agent-failed', 'backlog');
  source(at)['agent-finished'].emit();
  b.events.drain();
  const detail = await b.tasks.get({ id: taskId }, USER);
  const moved = detail.events.find((event) => event.via === 'agent-finished');
  if (!moved) throw new Error('missing');
  const undo = (eventId: string) => attempt(() => b.tasks.undoTransition({ eventId }, USER));

  t.clock.advance(600_000);
  await undo(moved.id);
  expect(b.row(taskId)).toMatchObject({ state_id: 'in-progress', status: 'in-progress' });
  await expect(undo(moved.id)).rejects.toEqual(code('tasks.undo_stale'));

  source(at)['agent-failed'].emit();
  b.events.drain();
  const failed = (await b.tasks.get({ id: taskId }, USER)).events.find(
    (event) => event.via === 'agent-failed',
  );
  if (!failed) throw new Error('missing');
  await b.tasks.update({ id: taskId, ...status('done') }, USER);
  await expect(undo(failed.id)).rejects.toEqual(code('tasks.undo_stale'));
  expect(b.row(taskId)).toMatchObject({ state_id: 'done' });
});

it('L17 AC 9: 10 minutes and one millisecond later the undo is refused', async () => {
  const at = await linked('in-progress');
  await rule('agent-finished', 'in-review');
  source(at)['agent-finished'].emit();
  b.events.drain();
  const event = (await b.tasks.get({ id: at.taskId }, USER)).events.find((row) => row.via);
  if (!event) throw new Error('missing');
  t.clock.advance(600_001);
  await expect(attempt(() => b.tasks.undoTransition({ eventId: event.id }, USER))).rejects.toEqual(
    code('tasks.undo_expired'),
  );
  expect(b.row(at.taskId)).toMatchObject({ state_id: 'in-review' });
});

describe('the way back from needs-you (L17 §5.4)', () => {
  async function waiting() {
    const at = await linked('in-progress');
    await rule('agent-question', 'needs-you');
    const run = (patch: object = {}): EventPayload<'run.waiting'> => ({
      runId: at.runId,
      sessionId: at.sessionId,
      trigger: 'task',
      ...patch,
    });
    const emit = (
      name: 'run.waiting' | 'run.resumed' | 'run.cancelled' | 'run.failed',
      seq = 1,
    ) => {
      b.emit(name, run({ waitSeq: seq }));
      b.events.drain();
      return b.row(at.taskId)['state_id'];
    };
    return { ...at, emit };
  }

  it('L17 AC 14: an answered question returns the task, each time the run asks', async () => {
    const { taskId, runId, emit } = await waiting();
    expect(emit('run.waiting')).toBe('needs-you');
    expect(b.row(taskId)).toMatchObject({ pre_wait_state_id: 'in-progress' });
    expect(emit('run.resumed')).toBe('in-progress');
    expect(b.row(taskId)).toMatchObject({ pre_wait_state_id: null, waiting_reason: null });
    expect(b.history(taskId).at(-1)).toMatchObject({
      code: '::resumed',
      via: 'agent-question',
      dedup_key: `resume:${runId}:1`,
      from_state_id: 'needs-you',
    });
    expect(emit('run.waiting', 2)).toBe('needs-you');
    // The same fact read again moves nothing.
    expect(emit('run.resumed', 1)).toBe('needs-you');
    expect(emit('run.resumed', 2)).toBe('in-progress');
    const detail = await b.tasks.get({ id: taskId }, USER);
    expect(detail.events.some((event) => event.undoable)).toBe(false);
  });

  it('L17 AC 63: a run cancelled while it waits returns the task once', async () => {
    const { taskId, runId, emit } = await waiting();
    emit('run.waiting');
    expect(emit('run.cancelled')).toBe('in-progress');
    expect(b.history(taskId).at(-1)).toMatchObject({
      code: '::resumed',
      dedup_key: `end:${runId}`,
    });
    expect(emit('run.cancelled')).toBe('in-progress');
    expect(b.history(taskId).filter((event) => event['code'] === '::resumed')).toHaveLength(1);
  });

  it('a run that fails while it waits returns the task before its own rule speaks', async () => {
    const { taskId, emit } = await waiting();
    await rule('agent-failed', 'backlog');
    emit('run.waiting');
    expect(emit('run.failed')).toBe('backlog');
    expect(b.history(taskId).at(-1)).toMatchObject({ from_state_id: 'in-progress' });
  });

  it('a task that a person put there stays, also when the run asked before', async () => {
    const { taskId, emit } = await waiting();
    emit('run.waiting');
    await b.tasks.update({ id: taskId, ...status('planned') }, USER);
    await b.tasks.update({ id: taskId, ...status('needs-you') }, USER);
    expect(emit('run.resumed')).toBe('needs-you');
    expect(emit('run.cancelled')).toBe('needs-you');
  });
});
