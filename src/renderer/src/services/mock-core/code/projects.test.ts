import { topicMatches } from '@koda/contracts/topics';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createMockCore, fixtureId, mockUlid } from '..';
import { installCrypto } from '../context/test-files';

installCrypto();
function open(seed = 'default') {
  const core = createMockCore({ params: new URLSearchParams('live=off&seed=' + seed) });
  onTestFinished(() => core.dispose());
  return core;
}
const repoId = fixtureId('rep', 'acme-web');
const worktreeId = fixtureId('wtr', 'wt-checkout');
const profile = {
  provider: 'local',
  label: 'Lab',
  authorName: 'Test',
  authorEmail: 'test@example.org',
  signing: { kind: 'none' },
} as const;

it('L30 AC 2 and L20 §4.1 bind local grants to a window, review and trust one repository', async () => {
  const core = open('empty');
  const { code, app } = core.client;
  expect((await code.listRepos({})).items).toEqual([]);
  core.state.files.offer({
    name: 'demo',
    files: [
      { name: '.git/HEAD', bytes: new Uint8Array() },
      { name: 'main.ts', bytes: new TextEncoder().encode('hello  \n\n') },
    ],
  });
  const [path] = (await app.pickGrants({ kind: 'directory' })).value.grants;
  if (!path) throw new Error('Missing picker grant');
  await expect(code.addProject({ path, hostId: fixtureId('hst', 'remote') })).rejects.toMatchObject(
    { code: 'code.path_denied' },
  );
  await expect(core.connect().code.addProject({ path })).rejects.toMatchObject({
    code: 'path.grant_invalid',
  });
  const repo = (await code.addProject({ path })).value;
  await expect(code.addProject({ path })).rejects.toMatchObject({ code: 'path.grant_invalid' });
  expect(repo.trust).toBe('untrusted');
  const primary = repo.worktrees.find((t) => t.primary);
  if (!primary) throw new Error('Missing checkout');
  const diff = await code.diff({ worktreeId: primary.id, path: 'main.ts', staged: false });
  expect(diff.hunks[0]?.lines.map((line) => line.content)).toEqual(['hello  ', '']);
  core.state.files.offer({ name: '..', files: [] });
  const [invalid] = (await app.pickGrants({ kind: 'directory' })).value.grants;
  if (!invalid) throw new Error('Missing directory selection');
  await expect(code.addProject({ path: invalid })).rejects.toMatchObject({
    code: 'code.path_denied',
  });
  expect((await code.listRepos({})).items).toHaveLength(1);
  const input = { repoId: repo.id, from: { ref: 'main' } };
  await expect(code.createWorktree(input)).rejects.toMatchObject({ code: 'code.untrusted' });
  const { preview } = await code.getRepo({ repoId: repo.id, preview: true });
  await expect(
    code.trustProject({ repoId: repo.id, reviewHash: '0'.repeat(64) }),
  ).rejects.toMatchObject({ code: 'code.hash_stale' });
  if (!preview) throw new Error('Missing trust preview');
  expect(
    (await code.trustProject({ repoId: repo.id, reviewHash: preview.reviewHash })).value.trust,
  ).toBe('trusted');
  expect((await code.createWorktree(input)).value.repoId).toBe(repo.id);
  expect((await code.getRepo({ repoId: repo.id })).preview).toBeUndefined();
});
it('L20 §4.2 recreates only a registered missing non-primary tree and preserves its identity', async () => {
  const core = open();
  const code = core.client.code;
  const { value: t } = await code.createWorktree({ repoId, from: { ref: 'main' }, name: 'report' });
  const restore = { repoId, from: { missing: t.id } };
  await expect(code.createWorktree(restore)).rejects.toMatchObject({ code: 'worktree.name_taken' });
  await expect(
    code.createWorktree({ repoId, from: { missing: worktreeId } }),
  ).rejects.toMatchObject({ code: 'worktree.primary' });
  const before = await code.updateProject({ repoId, cleanup: { worktreeId: t.id, keep: true } });
  expect(before.value.worktrees.find((x) => x.id === t.id)?.keepAfterMerge).toBe(true);
  core.state.code.tree(t.id).state = 'missing';
  await expect(code.sourceControl({ worktreeId: t.id })).rejects.toMatchObject({
    code: 'code.worktree_not_found',
  });
  const other = core.state.code.tree(worktreeId);
  const beforePath = other.displayPath;
  other.displayPath = '…/report';
  await expect(code.createWorktree(restore)).rejects.toMatchObject({ code: 'worktree.name_taken' });
  other.displayPath = beforePath;
  const result = await code.createWorktree(restore);
  expect(result.value).toMatchObject({
    id: t.id,
    branch: t.branch,
    name: 'report',
    state: 'ready',
    keepAfterMerge: true,
    displayPath: '…/report',
  });
  expect((await code.getRepo({ repoId })).worktrees.filter((row) => row.id === t.id)).toHaveLength(
    1,
  );
});
it.each(['sha1', 'sha256'] as const)(
  'L20 AC 1, L20 AC 8 and L20 AC 28 validate a whole %s write and preserve changes on a failed command',
  async (format) => {
    const {
      client: { code },
      kernel,
      state,
    } = open();
    state.code.repo(repoId).objectFormat = format;
    const input = { worktreeId };
    const before = await code.sourceControl(input);
    const staged = before.changes.filter((c) => c.staged).map((c) => c.path);
    const path = before.changes.find((c) => !c.staged)!.path;
    await expect(code.stage({ ...input, paths: [path, 'absent'] })).rejects.toMatchObject({
      code: 'git.path_not_changed',
    });
    await expect(code.discard({ ...input, paths: [path, ...staged] })).rejects.toMatchObject({
      code: 'git.path_not_changed',
    });
    expect(await code.sourceControl(input)).toEqual(before);
    await code.unstage({ ...input, paths: staged });
    await expect(
      code.commit({ ...input, message: 'only staged', idempotencyKey: mockUlid(25) }),
    ).rejects.toMatchObject({ code: 'git.nothing_staged' });
    await code.stage({ ...input, paths: [path] });
    const command = { ...input, message: 'one', idempotencyKey: mockUlid(26) };
    const [a, b] = await Promise.all([code.commit(command), code.commit(command)]);
    expect(a).toEqual(b);
    expect(a.value.state.recentCommits[0]?.sha).toBe(a.value.sha);
    expect(a.value.sha).toHaveLength(format === 'sha1' ? 40 : 64);
    expect(a.value.state.changes.map((row) => row.path)).not.toContain(path);
    expect((await code.log(input)).items.filter((c) => c.message === 'one')).toHaveLength(1);
    await expect(code.commit({ ...command, message: 'another' })).rejects.toMatchObject({
      code: 'idempotency.conflict',
    });
    const changes = kernel.changesAfter(a.changeSeq - 2);
    expect(changes).toHaveLength(2);
    expect(changes.filter((row) => topicMatches('worktree:' + worktreeId, row))).toHaveLength(1);
    expect(changes.filter((row) => topicMatches('repo:' + repoId, row))).toHaveLength(1);
    const dirty = await code.sourceControl(input);
    expect((await code.stash(input)).value.changes).toEqual([]);
    expect((await code.stashPop({ ...input, index: 0 })).value.changes).toEqual(dirty.changes);
    await expect(code.stashPop({ ...input, index: 0 })).rejects.toMatchObject({
      code: 'git.stash_not_found',
    });
  },
);
it('L20 §5.6 ties Git profile restoration to the removing client and unchanged assignments', async () => {
  const core = open();
  const { code } = core.client;
  const id = (await code.createGitProfile(profile)).value.id;
  await code.updateProject({ repoId, gitProfileId: id });
  const {
    value: { snapshotToken, movedRepoIds },
  } = await code.removeGitProfile({ id });
  expect(movedRepoIds).toEqual([repoId]);
  await expect(core.connect().code.restoreGitProfiles({ snapshotToken })).rejects.toMatchObject({
    code: 'profile.undo_expired',
  });
  await code.restoreGitProfiles({ snapshotToken });
  expect((await code.getRepo({ repoId })).gitProfileId).toBe(id);
  const remove = await code.removeGitProfile({ id });
  await code.updateProject({ repoId, gitProfileId: fixtureId('gpr', 'gp-personal') });
  await expect(
    code.restoreGitProfiles({ snapshotToken: remove.value.snapshotToken }),
  ).rejects.toMatchObject({ code: 'profile.undo_expired' });
});
it('L20 §5.6 rejects a profile snapshot after thirty seconds', async () => {
  vi.useFakeTimers();
  const core = createMockCore({ params: new URLSearchParams('seed=empty') });
  onTestFinished(() => {
    core.dispose();
    vi.useRealTimers();
  });
  const { code } = core.client;
  const {
    value: { id },
  } = await code.createGitProfile(profile);
  const {
    value: { snapshotToken },
  } = await code.removeGitProfile({ id });
  vi.advanceTimersByTime(30000);
  await expect(code.restoreGitProfiles({ snapshotToken })).rejects.toMatchObject({
    code: 'profile.undo_expired',
  });
});
it('L20 §5.6 leaves an unpushed checkout ready for review only once pushed', async () => {
  const { code } = open().client;
  const worktreeId = fixtureId('wtr', 'wt-handoff');
  const before = await code.sourceControl({ worktreeId });
  expect(before.pushed).toBe(false);
  const paths = before.changes.map((c) => c.path);
  await code.stage({ worktreeId, paths });
  const {
    value: { state },
  } = await code.commit({
    worktreeId,
    message: 'Review the summary',
    idempotencyKey: mockUlid(66),
  });
  expect(state).toMatchObject({ ahead: 1, pushed: false });
  await code.push({ worktreeId, idempotencyKey: mockUlid(67) });
  expect(await code.sourceControl({ worktreeId })).toMatchObject({ ahead: 0, pushed: true });
  await expect(code.openInEditor({ worktreeId, path: 'docs/handoff.md' })).rejects.toMatchObject({
    code: 'code.path_denied',
  });
});
it('L20 AC 4 rejects stale scripts and records a simulated failed setup without executing the command', async () => {
  const core = open('empty');
  const { app, code } = core.client;
  const files = [
    {
      name: '.koda/worktree.json',
      bytes: new TextEncoder().encode(JSON.stringify({ setup: ['exit 2'] })),
    },
    { name: '.git/HEAD', bytes: new Uint8Array() },
    { name: 'readme.md', bytes: new TextEncoder().encode('#!example') },
  ];
  core.state.files.offer({ name: 'sample', files });
  const [path] = (await app.pickGrants({ kind: 'directory' })).value.grants;
  if (!path) throw new Error('Missing picker grant');
  const { value: repo } = await code.addProject({ path });
  const repoId = repo.id;
  const { preview } = await code.getRepo({ repoId, preview: true });
  const worktreeId = repo.worktrees[0]?.id;
  if (!worktreeId || !preview?.setup) throw new Error('Missing setup script');
  await code.trustProject({ repoId, reviewHash: preview.reviewHash });
  const command = { worktreeId, kind: 'setup' } as const;
  await expect(code.runWorktreeScript(command)).rejects.toMatchObject({
    code: 'code.script_not_approved',
  });
  await expect(code.approveScripts({ repoId, setupHash: 'a'.repeat(64) })).rejects.toMatchObject({
    code: 'code.hash_stale',
  });
  await code.approveScripts({ repoId, setupHash: preview.setup.hash });
  const {
    value: { terminalId },
  } = await code.runWorktreeScript(command);
  expect((await code.listTerminals({ worktreeId })).find((t) => t.id === terminalId)).toMatchObject(
    { state: 'exited', exitCode: 1 },
  );
  expect((await code.getRepo({ repoId })).worktrees[0]?.setupState).toBe('failed');
  expect((await code.openInEditor({ worktreeId, path: 'readme.md' })).value.revealed).toBe(true);
});

it('L24b §3.1: a folder of a host is typed, and a clone lands in the projects folder of the host', async () => {
  const core = open();
  const { code } = core.client;
  const hostId = fixtureId('hst', 'mac-mini');
  const { value } = await code.addProject({ hostId, path: '~/work/site/' });
  expect(value).toMatchObject({ hostId, name: 'site', trust: 'untrusted' });
  // The same folder is the same project.
  const again = await code.addProject({ hostId, path: '/Users/dev/work/site' });
  expect(again.value.id).toBe(value.id);
  const { preview } = await code.getRepo({ repoId: value.id, preview: true });
  expect(preview?.realpath).toBe('/Users/dev/work/site');
  const url = 'https://github.com/acme/tools.git';
  const cloned = (await code.cloneOnHost({ hostId, url })).value;
  expect(cloned).toMatchObject({ hostId, name: 'tools', owner: 'acme', host: 'github' });
  const there = await code.getRepo({ repoId: cloned.id, preview: true });
  expect(there.preview?.realpath).toBe('/Users/dev/koda/tools');
  for (const refused of [
    code.addProject({ hostId: fixtureId('hst', 'nowhere'), path: '/srv/app' }),
    code.cloneOnHost({ hostId: 'hst_local', url }),
  ])
    await expect(refused).rejects.toMatchObject({ code: 'host.not_found' });
  await expect(code.cloneOnHost({ hostId, url: 'ext::sh -c true' })).rejects.toMatchObject({
    code: 'git.url_refused',
  });
  await expect(code.cloneOnHost({ hostId, url, dir: 'work' })).rejects.toMatchObject({
    code: 'code.path_denied',
  });
});
it('L20 §5.3.1: a folder without Git is a project, and what needs Git says so', async () => {
  const core = open('empty');
  const { code, app } = core.client;
  core.state.files.offer({ name: 'notes', files: [{ name: 'a.md', bytes: new Uint8Array() }] });
  const [path] = (await app.pickGrants({ kind: 'directory' })).value.grants;
  if (!path) throw new Error('Missing picker grant');
  const { value: repo } = await code.addProject({ path });
  expect(repo).toMatchObject({ git: false, name: 'notes' });
  const at = { worktreeId: repo.worktrees[0]?.id as `wtr_${string}` };
  const none = { code: 'git.not_a_repository' };
  await expect(code.sourceControl(at)).rejects.toMatchObject(none);
  await expect(
    code.commit({ ...at, message: 'x', idempotencyKey: mockUlid(70) }),
  ).rejects.toMatchObject(none);
  await expect(
    code.createWorktree({ repoId: repo.id, from: { ref: 'main' } }),
  ).rejects.toMatchObject(none);
  expect((await code.getRepo({ repoId: repo.id })).folder).toEqual({
    contains: [],
    canStartGit: true,
  });
  const { value: started } = await code.startGit({ repoId: repo.id });
  expect(started).toMatchObject({ id: repo.id, defaultBranch: 'main' });
  expect(started.git).toBeUndefined();
  expect((await code.sourceControl(at)).branch).toBe('main');
});
