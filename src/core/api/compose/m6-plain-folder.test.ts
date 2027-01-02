import { existsSync } from 'node:fs';
import { mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { checkoutFixture, fixtureGit } from '../../../../test/fixtures/git';
import { desktopFixture, turn, type Desktop } from './m4-fixture';
import { call, done } from './m4-proposal-fixture';

/** A project that is a folder without a Git repository (L20 §5.1, ADR 0212). */

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

async function plain(app: Desktop, name = 'notes') {
  const root = join(await realpath(app.home), name);
  await mkdir(root, { recursive: true });
  await writeFile(join(root, 'a.md'), 'base\n');
  await writeFile(join(root, 'AGENTS.md'), 'Write in short sentences.\n');
  const { code } = app.client;
  const { value } = await code.addProject({ path: await app.grant(root, 'directory') });
  const tree = value.worktrees.find((w) => w.primary);
  if (!tree) throw new Error('no folder to work in');
  return { root, added: value, repoId: value.id, worktreeId: tree.id };
}
async function trust({ client: { code } }: Desktop, repoId: `rep_${string}`) {
  const { preview } = await code.getRepo({ repoId, preview: true });
  if (!preview) throw new Error('no preview');
  await code.trustProject({ repoId, reviewHash: preview.reviewHash });
  return preview;
}
async function session(app: Desktop, worktreeId: `wtr_${string}`, name = 'Writer') {
  const { agent } = await app.chat(name, 'auto-edit');
  const { value } = await app.client.conversations.create({
    ...{ kind: 'session', agentIds: [agent.id], worktreeId },
  });
  await app.client.conversations.update({ id: value.id, permissionMode: 'auto-edit' });
  const send = async (text: string) =>
    (
      await app.client.sessions.send({
        ...{ conversationId: value.id, text, delivery: 'queue', uploadIds: [] },
      })
    ).value;
  return { conversationId: value.id, send };
}

it('L20 AC 46: a folder without Git is a project that a person can trust', async () => {
  const app = await desktop();
  const { code } = app.client;
  const { added, repoId, worktreeId } = await plain(app);
  expect(added).toMatchObject({ name: 'notes', owner: 'local', host: 'local', git: false });
  expect(added.trust).toBe('untrusted');
  expect((await code.listRepos({})).items).toEqual([added]);
  const preview = await trust(app, repoId);
  expect(preview.entries).toEqual([{ kind: 'file', name: 'AGENTS.md', display: 'AGENTS.md' }]);
  expect(preview.setup).toBeUndefined();
  const page = await code.getRepo({ repoId });
  expect(page).toMatchObject({ trust: 'trusted', git: false });
  expect(page.folder).toEqual({ contains: [], canStartGit: true });

  expect(await code.listTerminals({ worktreeId })).toEqual([]);
  await app.restart();
  expect((await app.client.code.getRepo({ repoId })).git).toBe(false);
});

it('L06 §5.13: what the file tools change in a folder without Git can be undone', async () => {
  const app = await desktop();
  const { root, repoId, worktreeId } = await plain(app);
  await trust(app, repoId);
  const { conversationId, send } = await session(app, worktreeId);
  await app.load([
    turn([call('read_file', { path: 'a.md' })]),
    turn([call('write_file', { path: 'a.md', content: 'from the agent\n' })]),
    turn([call('write_file', { path: 'new.md', content: 'made\n' })]),
    done,
  ]);
  const { runId, messageId } = await send('Write it down');
  await app.waitForRun(runId);
  expect(await readFile(join(root, 'a.md'), 'utf8')).toBe('from the agent\n');
  // What the model hears: the folder and its instructions, and no branch.
  const [first] = await app.calls();
  const said = JSON.stringify(first);
  expect(said).toContain('Write in short sentences.');
  // Once as the text of the prompt, once as JSON around it.
  expect(said).toContain(JSON.stringify(root).slice(1, -1));
  expect(said).not.toMatch(/branch: ?HEAD/i);

  // What its file tools changed can be undone, as in a conversation without a project.
  const rewound = await app.client.sessions.rewind({
    ...{ conversationId, toMessageId: messageId, files: 'restore' },
  });
  expect([...rewound.value.restoredPaths].sort()).toEqual(
    ['a.md', 'new.md'].map((name) => join(root, name)),
  );
  expect(await readFile(join(root, 'a.md'), 'utf8')).toBe('base\n');
  expect(existsSync(join(root, 'new.md'))).toBe(false);
  expect(existsSync(join(root, '.git'))).toBe(false);
});

it('ADR 0212: a conversation in a folder without Git goes on in the same folder', async () => {
  const app = await desktop();
  const { repoId, worktreeId } = await plain(app);
  await trust(app, repoId);
  const { send, conversationId } = await session(app, worktreeId);
  await app.load([done]);
  await app.waitForRun((await send('Hello')).runId);
  const { items } = await app.client.messages.list({ conversationId, limit: 20 });
  const last = items.find((m) => m.author.kind === 'agent');
  if (!last) throw new Error('no answer');
  const fork = await app.client.conversations.fork({ fromMessageId: last.id });
  expect(fork.value.worktreeId).toBe(worktreeId);
});

it('L20 AC 46: each thing that only Git can do says that there is no repository', async () => {
  const app = await desktop();
  const { code, tasks } = app.client;
  const { repoId, worktreeId } = await plain(app);
  await trust(app, repoId);
  const paths = ['a.md'];
  const each: Record<string, () => Promise<unknown>> = {
    sourceControl: () => code.sourceControl({ worktreeId }),
    diff: () => code.diff({ worktreeId, path: 'a.md', staged: false }),
    log: () => code.log({ worktreeId }),
    stashList: () => code.stashList({ worktreeId }),
    fetch: () => code.fetch({ repoId }),
    stage: () => code.stage({ worktreeId, paths }),
    unstage: () => code.unstage({ worktreeId, paths }),
    discard: () => code.discard({ worktreeId, paths }),
    commit: () =>
      code.commit({ worktreeId, message: 'x', idempotencyKey: '01ARZ3NDEKTSV4RRFFQ6000001' }),
    push: () => code.push({ worktreeId, idempotencyKey: '01ARZ3NDEKTSV4RRFFQ6000002' }),
    stash: () => code.stash({ worktreeId }),
    stashPop: () => code.stashPop({ worktreeId, index: 0 }),
    createWorktree: () => code.createWorktree({ repoId, from: { ref: 'main' } }),
    runWorktreeScript: () => code.runWorktreeScript({ worktreeId, kind: 'setup' }),
    addNote: () =>
      code.addNote({ scope: worktreeId, path: 'a.md', line: 1, side: 'new', body: 'x' }),
    confirmGitConfig: () => code.confirmGitConfig({ repoId, gitConfigHash: 'a'.repeat(64) }),
    approveScripts: () => code.approveScripts({ repoId, setupHash: 'a'.repeat(64) }),
    remoteName: () => code.updateProject({ repoId, remoteName: 'origin' }),
  };
  for (const [name, ask] of Object.entries(each))
    await expect(ask(), name).rejects.toMatchObject({ code: 'git.not_a_repository' });
  const { value: task } = await tasks.create({ title: 'A branch for this' });
  await expect(tasks.createBranch({ id: task.id, repoId })).rejects.toMatchObject({
    code: 'git.not_a_repository',
  });
  // The forge has nothing to say either, and it says so without an error of its own.
  expect((await code.getRepo({ repoId })).forgeStatus.state).toBe('no-account');
  // Only for the whole folder is the answer about it, and the project can still go.
  await expect(code.removeWorktree({ worktreeId })).rejects.toMatchObject({
    code: 'worktree.primary',
  });
  await code.removeProject({ repoId });
  expect((await code.listRepos({})).items).toEqual([]);
});

it('L20 AC 46: `git init` turns the same project into a repository, and back', async () => {
  const app = await desktop();
  const { code } = app.client;
  const { root, repoId, worktreeId } = await plain(app);
  await trust(app, repoId);
  const { send, conversationId } = await session(app, worktreeId);

  const git = await fixtureGit(root);
  await git('init', '-b', 'trunk');
  const [listed] = (await code.listRepos({})).items;
  expect(listed).toMatchObject({ id: repoId, name: 'notes', defaultBranch: 'trunk' });
  expect(listed?.git).toBeUndefined();
  // What `git init` writes is nothing to review, so nobody is asked again.
  expect(listed?.trust).toBe('trusted');
  const state = await code.sourceControl({ worktreeId });
  expect(state.branch).toBe('trunk');
  expect(state.changes.map(({ path }) => path).sort()).toEqual(['AGENTS.md', 'a.md']);

  await app.load([turn([call('write_file', { path: 'b.md', content: 'made\n' })]), done]);
  const { runId, messageId } = await send('Go on');
  await app.waitForRun(runId);
  const kinds = () =>
    app.db.prepare('select kind from checkpoints where run_id=?').pluck().all(runId);
  expect(kinds()).toEqual(['git']);
  const back = () =>
    app.client.sessions.rewind({ conversationId, toMessageId: messageId, files: 'restore' });
  expect((await back()).value.restoredPaths).toEqual(['b.md']);

  await rm(join(root, '.git'), { recursive: true });
  expect(await code.getRepo({ repoId })).toMatchObject({ id: repoId, git: false });
  await expect(code.sourceControl({ worktreeId })).rejects.toMatchObject({
    code: 'git.not_a_repository',
  });
  await app.load([turn([call('write_file', { path: 'c.md', content: 'made\n' })]), done]);
  await app.waitForRun((await send('And on')).runId);
  expect(existsSync(join(root, 'c.md'))).toBe(true);
});

it('L20 AC 46: a repository with more in it than `git init` writes is for the person to read', async () => {
  const app = await desktop();
  const { code } = app.client;
  const { root, repoId, worktreeId } = await plain(app);
  await trust(app, repoId);
  const git = await fixtureGit(root);
  await git('init', '-b', 'main');
  await git('remote', 'add', 'origin', 'https://github.com/example/demo.git');
  const page = await code.getRepo({ repoId, preview: true });
  expect(page).toMatchObject({ name: 'demo', owner: 'example', host: 'github' });
  const { send } = await session(app, worktreeId);
  await app.load([done]);
  const { runId } = await send('Go on');
  await app.waitForRun(runId, 'failed');
  const failed = app.db.prepare('select error_code from runs where id=?').pluck().get(runId);
  expect(failed).toBe('code.git_config_changed');
  await code.confirmGitConfig({ repoId, gitConfigHash: page.preview?.gitConfigHash ?? '' });
  await app.load([done]);
  await app.waitForRun((await send('Again')).runId);
});

it('ADR 0212: Koda starts a repository when the person asks for one, and nothing else', async () => {
  const app = await desktop();
  const { code } = app.client;
  const { root, repoId, worktreeId } = await plain(app);
  const { value } = await code.startGit({ repoId });
  expect(value).toMatchObject({ id: repoId, trust: 'untrusted' });
  expect(value.git).toBeUndefined();
  expect(existsSync(join(root, '.git', 'hooks'))).toBe(false);
  expect((await code.sourceControl({ worktreeId })).recentCommits).toEqual([]);
  // A second click finds what the first one made.
  expect((await code.startGit({ repoId })).value).toMatchObject({ id: repoId });
});

it('L20 AC 47: a folder in a repository, and one with repositories in it, are folders', async () => {
  const app = await desktop();
  const { code } = app.client;
  const parent = join(await realpath(app.home), 'work');
  await mkdir(parent);
  await checkoutFixture(parent, 'sha1');
  const around = await plain(app, 'work');
  expect((await code.getRepo({ repoId: around.repoId })).folder).toEqual({
    contains: ['repo'],
    canStartGit: false,
  });
  const within = await plain(app, join('work', 'repo', 'docs'));
  expect(within.added).toMatchObject({ name: 'docs', git: false });
  expect((await code.getRepo({ repoId: within.repoId })).folder).toEqual({
    ...{ inside: 'repo', contains: [], canStartGit: false },
  });
  await expect(code.startGit({ repoId: within.repoId })).rejects.toMatchObject({
    code: 'code.path_denied',
  });
});

it('L20 AC 47, L03 §5.13: nobody makes a project of the home folder or of the inside of a repository', async () => {
  // The Core of a test is one of Linux unless it is told otherwise, and each system has its own folders.
  const app = await desktop(undefined, process.platform);
  const system = process.platform === 'win32' ? 'C:\\Windows' : '/etc';
  const { code } = app.client;
  const add = async (path: string) =>
    code.addProject({ path: await app.grant(await realpath(path), 'directory') });
  const { root } = await checkoutFixture(app.home, 'sha1');
  for (const path of [app.home, join(root, '.git'), join(root, '.git', 'hooks'), '/', system])
    await expect(add(path), path).rejects.toMatchObject({ code: 'folder.forbidden' });
  expect((await code.listRepos({})).items).toEqual([]);
});
