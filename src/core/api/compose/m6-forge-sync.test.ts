import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture, POLL } from './m4-fixture';
import { gitLabProject } from './m6-gitlab-project-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

it.each(['issues', 'pipelines'] as const)(
  'L20 AC 30: preserve independent refresh results when %s completes first',
  async (first) => {
    let retry = false;
    let started = false;
    let resume: () => void = () => {};
    const delayed = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const { app, code, repoId } = await gitLabProject(desktop, 'sha256', async (request, path) => {
      if (request.method !== 'GET' || !['/issues', '/pipelines'].includes(path))
        return new Response(null, { status: 404 });
      if (!retry && path !== '/' + first) {
        started = true;
        await delayed;
      }
      return !retry && path === '/issues' ? new Response(null, { status: 503 }) : Response.json([]);
    });
    const job = () =>
      app.db
        .prepare(
          'select state,last_error,network_error,next_due_at,last_success_at from sync_jobs where id=?',
        )
        .get('forge:' + repoId);
    const resources = () =>
      app.db
        .prepare(
          'select resource,last_status,last_error,backoff_ms,next_poll_at from forge_sync where repo_id=? order by resource',
        )
        .all(repoId);
    const refresh = (resource: 'issues' | 'pipelines') => code.refreshForge({ repoId, resource });
    const success = async () => {
      const { value } = await refresh('pipelines');
      expect(value).toEqual({ ok: true });
    };
    const failure = () =>
      expect(refresh('issues')).rejects.toMatchObject({ code: 'forge.unavailable' });
    const pending = first === 'issues' ? success() : failure();
    try {
      await expect.poll(() => started, POLL).toBe(true);
      if (first === 'issues') await failure();
      else await success();
      expect(job()).toMatchObject({ state: 'running' });
    } finally {
      resume();
      await pending;
    }
    const now = app.clock.now();
    expect.soft(resources()).toEqual([
      {
        resource: 'issues',
        last_status: 503,
        last_error: 'forge.unavailable',
        backoff_ms: 30000,
        next_poll_at: now + 30000,
      },
      {
        resource: 'pipelines',
        last_status: 200,
        last_error: null,
        backoff_ms: 0,
        next_poll_at: now + 60000,
      },
    ]);
    expect.soft(job()).toMatchObject({
      state: 'failing',
      last_error: 'forge.unavailable',
      network_error: 0,
      next_due_at: now + 30000,
    });
    retry = true;
    expect((await refresh('issues')).value).toEqual({ ok: true });
    expect(job()).toEqual({
      state: 'idle',
      last_error: null,
      network_error: 0,
      last_success_at: now,
      next_due_at: now + 60000,
    });
    expect((await code.forgeStatus({ repoId })).state).toBe('ok');
  },
);

it('R4731: the job leaves the bar with the account and comes back after a new sign-in', async () => {
  const { app, code, repoId, accountId, signIn } = await gitLabProject(desktop, 'sha1', () =>
    Response.json([]),
  );
  const jobs = () => app.db.prepare("select id from sync_jobs where kind='forge'").pluck().all();
  const shown = async () => {
    app.clock.advance(300);
    return (await app.client.status.snapshot({})).syncDetail.jobs.map((job) => job.kind);
  };
  const poll = () => code.refreshForge({ repoId, resource: 'issues' });
  await poll();
  expect(jobs()).toEqual(['forge:' + repoId]);
  await expect.poll(shown, POLL).toContain('forge');

  await app.client.integrations.disconnectAccount({ id: 'gitlab', accountId });
  expect(jobs()).toEqual([]);
  await expect.poll(shown, POLL).not.toContain('forge');
  await expect(poll()).rejects.toBeDefined();
  expect(jobs()).toEqual([]);

  // The account comes back under another id, so the profile names it again.
  const next = await signIn();
  const { profiles } = await code.listGitProfiles({});
  const profile = profiles[0];
  if (!profile) throw new Error('Missing profile');
  await code.updateGitProfile({ id: profile.id, patch: { accountId: next } });
  await poll();
  expect(jobs()).toEqual(['forge:' + repoId]);
  await expect.poll(shown, POLL).toContain('forge');
});

it('R4731: the job leaves the bar when the forge rejects the sign-in', async () => {
  let rejected = false;
  const { app, code, repoId } = await gitLabProject(
    desktop,
    'sha1',
    () => (rejected ? new Response(null, { status: 401 }) : Response.json([])),
    () => (rejected ? new Response(null, { status: 401 }) : undefined),
  );
  const jobs = () => app.db.prepare("select id from sync_jobs where kind='forge'").pluck().all();
  await code.refreshForge({ repoId, resource: 'issues' });
  expect(jobs()).toEqual(['forge:' + repoId]);
  rejected = true;
  await expect(code.refreshForge({ repoId, resource: 'issues' })).rejects.toBeDefined();
  await expect.poll(jobs, POLL).toEqual([]);
});
