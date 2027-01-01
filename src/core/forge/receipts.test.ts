import { expect, it } from 'vitest';
import { migratedTestDb, seedToolRun } from '../db/testing';
import { KodaError, toIso } from '../kernel';
import { markUnsent } from '../provider-net';
import { caller, pull, setup, sha } from './fixture';
import { repeatMs, settlingMs } from './receipts';
const fixture = setup(migratedTestDb, seedToolRun);

const merged = { ...pull, state: 'closed', merged: true, merged_at: '2026-01-02T00:00:00Z' };
const offline = () => markUnsent(new KodaError('net.unreachable'));
function mergeable(put: (count: number) => 'merge' | 'refuse' | Error) {
  const state = { puts: 0, merged: false };
  const f = fixture((r, path) => {
    if (r.method === 'PUT') {
      const outcome = put(++state.puts);
      if (outcome === 'refuse') return new Response(null, { status: 406 });
      state.merged ||= outcome === 'merge' || outcome instanceof TypeError;
      if (outcome instanceof Error) throw outcome;
      return Response.json({ merged: true });
    }
    if (path.endsWith('/pulls/3')) return Response.json(state.merged ? merged : pull);
    return Response.json({ allow_squash_merge: true, allow_merge_commit: true });
  });
  const run = (method: 'squash' | 'merge' = 'squash') =>
    f.service.merge({ ...f.subject, method, expectedHeadSha: sha, deleteBranch: false }, caller);
  return { f, state, run };
}

it('L20 §5.8 / R4070: a merge that never left the machine can be sent again at once', async () => {
  const { state, run } = mergeable((n) => (n === 1 ? offline() : 'merge'));
  await expect(run()).rejects.toMatchObject({ code: 'net.unreachable' });
  expect(await run()).toMatchObject({ value: { state: 'merged' } });
  expect(state.puts).toBe(2);
});
it('L20 §5.8 / R4070: an explicit refusal of any kind leaves no receipt', async () => {
  const { state, run } = mergeable((n) => (n === 1 ? 'refuse' : 'merge'));
  await expect(run()).rejects.toMatchObject({ code: 'forge.unavailable' });
  expect(await run()).toMatchObject({ value: { state: 'merged' } });
  expect(state.puts).toBe(2);
});
it('L20 §5.8 / R4070: a merge whose answer was lost is recognised and never sent twice', async () => {
  const { state, run } = mergeable(() => new TypeError('connection reset'));
  await expect(run()).rejects.toMatchObject({ code: 'forge.unavailable' });
  expect(await run()).toMatchObject({ value: { state: 'merged' } });
  expect(state.puts).toBe(1);
  await expect(run()).rejects.toMatchObject({ code: 'forge.not_mergeable' });
});
it('L20 §5.8 / R4070: an unanswered merge waits for a settled state, whichever method is chosen next', async () => {
  // A reset has the same code as a refused connection. Without the mark nothing is proven.
  const { f, state, run } = mergeable((n) =>
    n === 1 ? new KodaError('net.unreachable') : 'merge',
  );
  await expect(run()).rejects.toMatchObject({ code: 'net.unreachable' });
  for (const method of ['squash', 'merge'] as const)
    await expect(run(method)).rejects.toMatchObject({ code: 'run.outcome_unknown' });
  expect(state.puts).toBe(1);
  f.clock.advance(settlingMs);
  expect(await run()).toMatchObject({ value: { state: 'merged' } });
  expect(state.puts).toBe(2);
});

it('L20 §5.9 / R4070: one failed answer does not disable a workflow run for good', async () => {
  let posts = 0;
  const run = {
    id: 1,
    status: 'completed',
    conclusion: 'failure',
    run_started_at: pull.created_at,
  };
  const f = fixture((r, path) => {
    if (r.method === 'POST') return new Response(null, { status: ++posts === 1 ? 502 : 201 });
    // The run started a minute before the attempt, on the provider's clock.
    const headers = { Date: new Date(f.clock.now()).toUTCString() };
    return Response.json(path.endsWith('/runs') ? { workflow_runs: [] } : run, { headers });
  });
  f.clock.advance(Date.parse(pull.created_at) + 60000 - f.clock.now());
  const rerun = () =>
    f.service.rerunChecks({ repoId: f.repoId, ids: ['run:1'], failedOnly: false }, caller);
  await expect(rerun()).rejects.toMatchObject({ code: 'forge.unavailable' });
  await expect(rerun()).rejects.toMatchObject({ code: 'run.outcome_unknown' });
  f.clock.advance(settlingMs);
  expect(await rerun()).toMatchObject({ value: { ok: true } });
  expect(posts).toBe(2);
});
it('L20 §5.9 / R4070: a rerun or cancel that took effect without an answer is not sent again', async () => {
  const posts: string[] = [];
  let status = 'completed';
  const f = fixture((r, path) => {
    if (r.method === 'POST') {
      posts.push(path.split('/').at(-1) ?? '');
      status = path.endsWith('/cancel') ? 'completed' : 'in_progress';
      return new Response(null, { status: 502 });
    }
    if (path.endsWith('/runs')) return Response.json({ workflow_runs: [] });
    return Response.json({ id: 1, status, conclusion: status === 'completed' ? 'failure' : null });
  });
  const rerun = () => f.service.rerunChecks({ repoId: f.repoId, ids: ['run:1'] }, caller);
  const cancel = () => f.service.cancelPipeline({ repoId: f.repoId, pipelineId: '1' }, caller);
  for (const action of [rerun, cancel]) {
    await expect(action()).rejects.toMatchObject({ code: 'forge.unavailable' });
    expect(await action()).toMatchObject({ value: { ok: true } });
  }
  expect(posts).toEqual(['rerun', 'cancel']);
});
it('L20 §5.9 / R4070: a lost dispatch is matched by its run, and an equal request much later is a new one', async () => {
  let posts = 0;
  const runs: object[] = [];
  const f = fixture((r) => {
    if (r.method !== 'POST') return Response.json({ workflow_runs: runs });
    posts++;
    runs.push({
      id: posts,
      head_branch: 'main',
      created_at: toIso(f.clock.now()),
      actor: { login: 'bob' },
    });
    throw new TypeError('lost');
  });
  const input = { repoId: f.repoId, workflow: 'deploy.yml', ref: 'main' };
  const dispatch = () => f.service.dispatchWorkflow(input, caller);
  await expect(dispatch()).rejects.toMatchObject({ code: 'forge.unavailable' });
  expect(await dispatch()).toMatchObject({ value: { ok: true } });
  expect(posts).toBe(1);
  await expect(dispatch()).rejects.toMatchObject({ code: 'forge.unavailable' });
  expect(posts).toBe(2);
  f.clock.advance(repeatMs);
  await expect(dispatch()).rejects.toMatchObject({ code: 'forge.unavailable' });
  expect(posts).toBe(3);
});
it('L20 §5.8 / R4070: a reply published without an answer is returned instead of posted twice', async () => {
  let posts = 0;
  const replies: object[] = [];
  const root = { id: 5, created_at: pull.created_at, content: { raw: 'why' } };
  const f = fixture((r, path) => {
    if (r.method === 'POST') {
      posts++;
      replies.push({
        id: 6,
        parent: { id: 5 },
        created_at: toIso(f.clock.now()),
        content: { raw: 'fixed' },
        user: { nickname: 'bob' },
      });
      throw new TypeError('lost');
    }
    if (path.endsWith('/comments'))
      return Response.json({ values: [{ ...root, user: { nickname: 'alice' } }, ...replies] });
    return Response.json({ values: [] });
  }, 'bitbucket');
  const reply = () => f.service.replyThread({ ...f.subject, threadId: '5', body: 'fixed' }, caller);
  await expect(reply()).rejects.toMatchObject({ code: 'forge.unavailable' });
  expect(await reply()).toMatchObject({ value: { id: '6', body: 'fixed' } });
  expect(posts).toBe(1);
});
it('L20 §5.8 / R4070: closing a pull again after a lost answer reads it first and may repeat', async () => {
  let writes = 0;
  const f = fixture((r) => {
    if (r.method === 'PATCH' && ++writes === 1) return new Response(null, { status: 502 });
    return Response.json(writes > 1 ? { ...pull, state: 'closed' } : pull);
  });
  const close = () => f.service.updatePull({ ...f.subject, state: 'closed' }, caller);
  await expect(close()).rejects.toMatchObject({ code: 'forge.unavailable' });
  expect(await close()).toMatchObject({ value: { state: 'closed' } });
  expect(writes).toBe(2);
});

const second = 1000;
/** A pull whose comments live on a provider with its own clock, `skew` ms from this machine's. */
function skewed(skew: number, dated = true) {
  const state = { posts: 0, skew };
  const replies: object[] = [];
  const root = { id: 5, created_at: pull.created_at, content: { raw: 'why' } };
  const add = (at: number) =>
    replies.push({
      id: 6 + replies.length,
      parent: { id: 5 },
      // The provider keeps whole seconds.
      created_at: toIso(Math.floor(at / second) * second),
      content: { raw: 'fixed' },
      user: { nickname: 'bob' },
    });
  const now = () => f.clock.now() + state.skew;
  const f = fixture((r, path) => {
    const headers: Record<string, string> = dated ? { Date: new Date(now()).toUTCString() } : {};
    if (r.method === 'POST') {
      state.posts++;
      add(now());
      if (state.posts === 1) throw new TypeError('lost');
      return Response.json(replies.at(-1), { status: 201, headers });
    }
    const values = path.endsWith('/comments')
      ? [{ ...root, user: { nickname: 'alice' } }, ...replies]
      : [];
    return Response.json({ values }, { headers });
  }, 'bitbucket');
  const reply = () => f.service.replyThread({ ...f.subject, threadId: '5', body: 'fixed' }, caller);
  return { f, state, reply, older: (ms: number) => add(now() - ms) };
}
it('L20 §5.8 / R4070: a local clock ahead of the provider does not post a comment twice', async () => {
  const { f, state, reply } = skewed(-90 * second);
  await expect(reply()).rejects.toMatchObject({ code: 'forge.unavailable' });
  f.clock.advance(settlingMs);
  expect(await reply()).toMatchObject({ value: { id: '6' } });
  expect(state.posts).toBe(1);
});
it('L20 §5.8 / R4070: a local clock corrected between two attempts does not post twice', async () => {
  const { f, state, reply } = skewed(-90 * second);
  await expect(reply()).rejects.toMatchObject({ code: 'forge.unavailable' });
  state.skew = 0;
  f.clock.advance(settlingMs);
  expect(await reply()).toMatchObject({ value: { id: '6' } });
  expect(state.posts).toBe(1);
});
it('L20 §5.8 / R4070: a local clock behind the provider does not claim an older equal comment', async () => {
  const { f, state, reply, older } = skewed(90 * second);
  older(60 * second);
  await expect(reply()).rejects.toMatchObject({ code: 'forge.unavailable' });
  f.clock.advance(settlingMs);
  // Comment 6 is older than the first attempt, so only comment 7 can be its effect.
  expect(await reply()).toMatchObject({ value: { id: '7' } });
  expect(state.posts).toBe(1);
});
it('L20 §5.8 / R4070: without a provider date a near equal comment leaves the outcome unknown', async () => {
  const { f, state, reply } = skewed(-90 * second, false);
  await expect(reply()).rejects.toMatchObject({ code: 'forge.unavailable' });
  f.clock.advance(settlingMs);
  await expect(reply()).rejects.toMatchObject({ code: 'run.outcome_unknown' });
  expect(state.posts).toBe(1);
});
