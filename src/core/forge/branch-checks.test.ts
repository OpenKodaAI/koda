import { expect, it } from 'vitest';
import { migratedTestDb, seedToolRun } from '../db/testing';
import { at, caller, noThreads, pull, setup, sha } from './fixture';
import { scope } from './protocol';

const fixture = setup(migratedTestDb, seedToolRun);
const next = '2'.repeat(40);

function project() {
  const paths: string[] = [];
  const state = { check: 'success', down: false };
  const f = fixture((_request, path) => {
    paths.push(path);
    if (state.down) return new Response(null, { status: 503 });
    if (path.endsWith('/pulls/3')) return Response.json(pull);
    if (path.endsWith('/pulls')) return Response.json([pull]);
    if (path === '/graphql')
      return Response.json({ data: { repository: { pullRequest: { reviewThreads: noThreads } } } });
    if (path.endsWith('/check-runs'))
      return Response.json({
        check_runs: [{ id: 1, name: 'lint', conclusion: state.check, completed_at: at }],
      });
    if (path.endsWith('/actions/runs')) return Response.json({ workflow_runs: [] });
    return Response.json([]);
  });
  const worktreeId = f.ids.next('wtr');
  f.db.conn
    .prepare(
      `insert into worktrees
         (id, repo_id, path, name, branch, base_branch, origin_kind, is_primary, created_at, updated_at)
       values (?, ?, '/project', 'main', ?, 'main', 'primary', 1, 0, 0)`,
    )
    .run(worktreeId, f.repoId, pull.head.ref);
  let count = 0;
  const run = (name: string, status: string, commit = sha) => {
    count += 1;
    f.db.conn
      .prepare(
        `insert into forge_objects (repo_id, kind, key, head_sha, state, payload_json, sort_at, fetched_at)
         values (?, 'pipeline', ?, ?, ?, ?, ?, 0)`,
      )
      .run(
        f.repoId,
        `${scope(f.target)}:${count}`,
        commit,
        status,
        JSON.stringify({ name }),
        count,
      );
  };
  const checks = (commit = sha) => f.branchChecks(f.repoId, worktreeId, commit);
  return { f, paths, state, worktreeId, run, checks };
}

it('L22 AC 17: joins the last run of each pipeline of the commit', () => {
  const { run, checks } = project();
  expect(checks()).toBeUndefined();
  run('CI', 'failure');
  expect(checks()).toBe('failing');
  run('CI', 'success');
  expect(checks()).toBe('passing');
  run('Release', 'queued');
  expect(checks()).toBe('pending');
  run('Docs', 'cancelled');
  expect(checks()).toBe('failing');
  expect(checks(next)).toBeUndefined();
});

it('L22 §5.1: the open pull decides while its head is this commit', async () => {
  const { f, state, run, checks } = project();
  run('CI', 'success');
  state.check = 'failure';
  await f.service.getPull(f.subject, caller);
  expect(checks()).toBe('failing');
  // The next commit has only its own pipelines until the pull moves there.
  run('CI', 'running', next);
  expect(checks(next)).toBe('pending');
});

it('L22 AC 17: unknown when the forge does not answer or the account expired', async () => {
  const { f, state, run, checks } = project();
  run('CI', 'success');
  state.down = true;
  await expect(f.events.poll(f.repoId, 'pipelines')).rejects.toBeDefined();
  expect(checks()).toBe('unknown');
  state.down = false;
  f.clock.advance(60 * 60_000);
  await f.events.poll(f.repoId, 'pipelines');
  run('CI', 'success');
  expect(checks()).toBe('passing');
  f.target.expired = true;
  expect(checks()).toBe('unknown');
});

it('R4426: a branch in the bar reads its pull and the pipelines, never the issues', async () => {
  const { f, paths, worktreeId } = project();
  f.start();
  const release = f.visible(f.repoId, { checksOf: worktreeId });
  const wait = async (what: string, times = 1) => {
    await expect
      .poll(() => {
        f.clock.advance(10_000);
        return paths.filter((path) => path.endsWith(what)).length;
      })
      .toBeGreaterThanOrEqual(times);
  };
  await wait('/pulls');
  await wait('/pulls/3', 2);
  await wait('/actions/runs', 2);
  expect(paths.filter((path) => path.endsWith('/issues'))).toEqual([]);
  // The list of the page still asks the provider: nobody keeps it current.
  const before = paths.length;
  await f.service.listPulls(f.list, caller);
  expect(paths.length).toBeGreaterThan(before);
  release();
  await expect
    .poll(() => {
      const seen = paths.length;
      f.clock.advance(120_000);
      return paths.length - seen;
    })
    .toBe(0);
});
