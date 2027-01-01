import { projectFixture } from '../../db/testing';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture } from './m4-fixture';
import { expect, it } from 'vitest';
import { accessFixture } from './m6-native-access-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

it('L08 AC 23, L16 AC 18/27: prove the current GitLab branch and reconcile one approved non-force push', async () => {
  const { project, t, declared, start, delivered, error } = await accessFixture(
    'gitlab',
    desktop,
    projectFixture,
  );
  expect(declared).toEqual(expect.arrayContaining(['write', 'send', 'network', 'publish']));
  const { runId, approve } = await start(project.push);
  expect(project.prepare).not.toHaveBeenCalled();
  await approve();
  await t.waitForRun(runId);
  expect(error()).toBeUndefined();
  expect(project.prepare.mock.calls[0]?.[0]).toEqual({
    kind: 'push',
    branch: project.push.branch,
    force: false,
  });
  expect(project.performed).toEqual(['reconcile']);
  expect(delivered).toEqual([
    'https://gitlab.com/api/v4/projects/4',
    'https://gitlab.com/api/v4/projects/4/repository/branches/feature%2Ftopic',
  ]);
});

it.each([
  'head',
  'repo',
  'branch',
  'remote',
  'account',
  'changed',
  'path',
  'egress',
  'protected',
  'cannot push',
  'other name',
] as const)('L09 AC 27, L16 AC 18: deny a changed or unauthorized GitLab %s', async (what) => {
  const { project, t, start, error } = await accessFixture('gitlab', desktop, projectFixture);
  const { plan, branch, target, allowHost, prepare } = project;
  const { endpoint, push } = plan;
  if (!endpoint || !push) throw new Error('missing test plan');
  const change = {
    head: () => {
      push.head = '1'.repeat(64);
    },
    repo: () => {
      push.repoId = 'other';
    },
    branch: () => {
      push.branch = 'main';
    },
    remote: () => {
      endpoint.digest = '2'.repeat(64);
    },
    account: () => {
      plan.accountId = 'other';
    },
    path: () => {
      target.path = 'other/team';
    },
    egress: () => allowHost.mockReturnValue(false),
    protected: () => {
      branch.protected = true;
    },
    'cannot push': () => {
      branch.can_push = false;
    },
    'other name': () => {
      branch.name = 'other';
    },
    changed: () =>
      prepare.mockImplementationOnce(async () => {
        target.path = 'moved/repo';
        return plan;
      }),
  };
  change[what]();
  const { runId, approve } = await start(project.push);
  await approve();
  await t.waitForRun(runId);
  expect(error()).toBeDefined();
  expect(project.performed).toHaveLength(0);
});

it.each([403, 404])(
  'L16 AC 18: insufficient REST scope or a new branch (%i) prevents this push',
  async (status) => {
    const { project, t, start, delivered, error } = await accessFixture(
      'gitlab',
      desktop,
      projectFixture,
    );
    project.branchProbe.mockReturnValue(new Response(null, { status }));
    const { runId, approve } = await start(project.push);
    await approve();
    await t.waitForRun(runId);
    expect(error()).toBeDefined();
    expect(project.performed).toHaveLength(0);
    expect(project.branchProbe).toHaveBeenCalledOnce();
    expect(delivered).toHaveLength(2);
  },
);

it('L09 AC 27: recheck the account after branch verification', async () => {
  const { project, t, start, source, error } = await accessFixture(
    'gitlab',
    desktop,
    projectFixture,
  );
  project.branchProbe.mockImplementation(() => {
    source.abort();
    return Response.json(project.branch);
  });
  const { runId, approve } = await start(project.push);
  await approve();
  await t.waitForRun(runId);
  expect(error()).toBeDefined();
  expect(project.performed).toHaveLength(0);
  expect(project.branchProbe).toHaveBeenCalledOnce();
});
