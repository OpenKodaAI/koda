import { expect, it, onTestFinished } from 'vitest';
import { createMockCore, fixtureId, mockUlid } from '..';
import { installCrypto } from '../context/test-files';
import { prKey } from '../code/shared';

installCrypto();
const repoId = fixtureId('rep', 'acme-web');
const subject = { repoId, number: 412 };
function setup() {
  const core = createMockCore({ params: new URLSearchParams('live=off') });
  onTestFinished(() => core.dispose());
  return core;
}
it('L20 §9.4 makes one task of an assigned issue and reuses it on reassignment', async () => {
  const { code, tasks } = setup().client;
  const assign = (name: string) =>
    code.assignIssue({ repoId, number: 1298, agentId: fixtureId('agt', name) });
  const first = (await assign('nova')).value;
  expect(await tasks.get({ id: first.taskId })).toMatchObject({
    source: 'github',
    title: 'Hero image causes layout shift on mobile',
    assigneeAgentId: fixtureId('agt', 'nova'),
    external: { key: '#1298', sync: 'synced' },
  });
  expect((await assign('rune')).value).toEqual(first);
  expect(await tasks.get({ id: first.taskId })).toMatchObject({
    assigneeAgentId: fixtureId('agt', 'rune'),
  });
  await expect(tasks.importIssue({ repoId, number: 1298 })).rejects.toMatchObject({
    code: 'tasks.already_imported',
    messageRef: { params: { taskId: first.taskId } },
  });
});

it('L20 §5.7 binds the cache and continuation to current account, resource and rows', async () => {
  const core = setup();
  const { code } = core.client;
  const { pulls, pullAccounts } = core.state.code;
  const first = await code.getPull(subject);
  for (let number = 501; number < 540; number++) {
    const id = prKey(repoId, number);
    pulls.set(id, { ...first, number });
    pullAccounts.set(id, fixtureId('acc', 'gh-acme'));
  }
  const cached = () => code.listPulls({ repoId, state: 'all', cacheOnly: true });
  expect((await cached()).items).toHaveLength(30);
  const open = { repoId, state: 'open' } as const;
  const { items, nextCursor } = await code.listPulls(open);
  if (!nextCursor) throw new Error('No continuation');
  expect(items).toHaveLength(30);
  const more = await code.listPulls({ ...open, cursor: nextCursor });
  expect(more.items.every((p) => !items.some((v) => v.number === p.number))).toBe(true);
  await expect(
    code.listPulls({ repoId, state: 'draft', cursor: nextCursor }),
  ).rejects.toMatchObject({ code: 'forge.unavailable' });
  pulls.delete(prKey(repoId, 539));
  await expect(code.listPulls({ ...open, cursor: nextCursor })).rejects.toMatchObject({
    code: 'forge.unavailable',
  });
  for (const key of pullAccounts.keys()) pullAccounts.set(key, 'other-account');
  expect((await cached()).items).toEqual([]);
  await code.updateProject({ repoId, gitProfileId: fixtureId('gpr', 'gp-personal') });
  await expect(cached()).rejects.toMatchObject({ code: 'integrations.account_expired' });
  const project = core.state.code.repo(repoId);
  project.trust = 'untrusted';
  await expect(code.getPull(subject)).rejects.toMatchObject({ code: 'forge.unavailable' });
});
it('L20 §5.8 rejects all selected notes when one is stale', async () => {
  const core = setup();
  const { code } = core.client;
  const scope = prKey(repoId, subject.number);
  const before = await code.pullTimeline(subject);
  const { items } = await code.pullFiles(subject);
  const file = items[0];
  if (!file) throw new Error('Missing review file');
  const path = file.path;
  const diff = await code.pullDiff({ ...subject, path });
  const line = diff.hunks.flatMap((h) => h.lines).find((l) => l.kind === 'add')?.newNumber;
  if (!line) throw new Error('Missing added line');
  const base = { scope, path, line, side: 'new' } as const;
  const one = await code.addNote({ ...base, body: 'Ready' });
  const two = await code.addNote({ ...base, body: 'Stale' });
  const stored = core.state.code.notes.get(two.value.id);
  if (!stored) throw new Error('Missing note');
  stored.commitSha = '0'.repeat(40);
  await expect(
    code.submitReview({ ...subject, action: 'comment', notes: [one.value.id, two.value.id] }),
  ).rejects.toMatchObject({ code: 'forge.line_outdated' });
  expect(await code.pullTimeline(subject)).toEqual(before);
  expect(await code.listNotes({ scope })).toHaveLength(2);
});
it('L20 §5.8 binds a new pull to the published head, including the handoff checkout', async () => {
  const {
    client: { code },
  } = setup();
  const worktreeId = fixtureId('wtr', 'wt-handoff');
  const repoId = fixtureId('rep', 'acme-internal');
  const input = { worktreeId, title: 'Handoff', body: 'Summary' };
  await expect(code.createPull(input)).rejects.toMatchObject({ code: 'git.not_pushed' });
  const { changes } = await code.sourceControl({ worktreeId });
  const [selected, rejected] = changes;
  if (!selected || !rejected) throw new Error('Missing handoff files');
  await code.discard({ worktreeId, paths: [rejected.path] });
  await code.stage({ worktreeId, paths: [selected.path] });
  const commit = await code.commit({
    worktreeId,
    message: 'Prepare handoff',
    idempotencyKey: mockUlid(72),
  });
  await code.push({ worktreeId, idempotencyKey: mockUlid(73) });
  const { value: p } = await code.createPull(input);
  expect(p.headSha).toEqual(commit.value.sha);
  expect(p.filesChanged).toBe(1);
  const files = await code.pullFiles({ repoId, number: p.number });
  expect(files.items.map((f) => f.path)).toEqual([selected.path]);
  expect(
    (await code.listPulls({ repoId, state: 'open' })).items.some((row) => row.number === p.number),
  ).toBe(true);
  expect(
    (await code.listPulls({ repoId, state: 'draft' })).items.some((row) => row.number === p.number),
  ).toBe(false);
  expect(
    (await code.getRepo({ repoId })).worktrees.find((w) => w.id === worktreeId)?.pullRequestNumber,
  ).toBe(p.number);
});
it('L20 AC 15: equal web pipeline snapshots keep account-specific keys and explanations', async () => {
  const core = setup();
  const { code } = core.client;
  const input = { repoId, pipelineId: 'pipe-1' };
  const original = await code.getPipeline(input);
  expect(original.failureSummary).toBeTruthy();
  const personal = core.state.connections.catalogue
    .get('github')
    ?.view.accounts.find((a) => a.id === fixtureId('acc', 'gh-maya'));
  if (!personal) throw new Error('Missing personal account');
  personal.status = 'connected';
  await code.updateProject({ repoId, gitProfileId: fixtureId('gpr', 'gp-personal') });
  const other = await code.getPipeline(input);
  expect(other.failureSummary).toBeUndefined();
  expect(other.attemptKey).not.toBe(original.attemptKey);
  expect(other).not.toHaveProperty('attempt');
  expect(other).not.toHaveProperty('summaries');
  expect(
    (await code.listPipelines({ repoId })).items.find((p) => p.id === input.pipelineId),
  ).toMatchObject({ attemptKey: other.attemptKey });
  await code.updateProject({ repoId, gitProfileId: fixtureId('gpr', 'gp-acme') });
  expect(await code.getPipeline(input)).toEqual(original);
});
it.each([true, false])('L20 §5.9: retry a workflow once with failedOnly=%s', async (failedOnly) => {
  const core = setup();
  const { code } = core.client;
  const input = { repoId, pipelineId: 'pipe-1' };
  const before = await code.getPipeline(input);
  const jobs = before.stages.flatMap((s) => s.jobs);
  const id = 'run:' + input.pipelineId;
  await expect(code.rerunChecks({ repoId, ids: [id, 'run:pipe-6'] })).rejects.toMatchObject({
    code: 'forge.not_found',
  });
  expect(await code.getPipeline(input)).toEqual(before);
  await code.rerunChecks({ repoId, ids: [id, id], failedOnly });
  const after = await code.getPipeline(input);
  expect(after.attemptKey).not.toBe(before.attemptKey);
  expect(after.failureSummary).toBeUndefined();
  expect(after.status).toBe('queued');
  expect(core.state.code.pipelines.get(input.pipelineId)?.attempt).toBe(2);
  const updated = after.stages.flatMap((s) => s.jobs);
  expect(updated).toHaveLength(jobs.length);
  for (const [i, job] of jobs.entries()) {
    if (failedOnly && job.status !== 'failure') expect(updated[i]).toEqual(job);
    else {
      expect(updated[i]).toMatchObject({ id: job.id, status: 'queued' });
      expect(updated[i]?.log).toBeUndefined();
    }
  }
});

it('L20 §5.9 refuses stale log offsets and prevents dispatch of unknown checks', async () => {
  const core = setup();
  const { code } = core.client;
  const job = [...core.state.code.pipelines.values()]
    .flatMap((p) => p.stages)
    .flatMap((s) => s.jobs)
    .find((j) => j.status === 'failure');
  if (!job) throw new Error('Missing job');
  job.log = 'é.ok';
  const stream = await code.jobLog({ repoId, jobId: job.id, after: 2 });
  const iter = stream[Symbol.asyncIterator]();
  expect((await iter.next()).value).toMatchObject({
    type: 'items',
    cursor: 5,
    items: [{ text: '.ok', offset: 2 }],
  });
  await iter.return?.();
  expect(core.feed.activeStreams).toBe(0);
  for (const after of [1, 6]) {
    const frames = [];
    for await (const frame of await code.jobLog({ repoId, jobId: job.id, after }))
      frames.push(frame);
    expect(frames).toEqual([{ type: 'resync', head: 0 }]);
  }
  const before = core.state.conversations.size;
  await expect(code.fixChecks({ ...subject, checkIds: ['not-a-check'] })).rejects.toMatchObject({
    code: 'forge.not_found',
  });
  expect(core.state.conversations.size).toBe(before);
});
it('L20 §5.9 / R4073: the mock retries only the GitLab jobs that Core would retry', async () => {
  const core = setup();
  const { code } = core.client;
  const input = { repoId, pipelineId: 'pipe-1' };
  const repo = core.state.code.repos.get(repoId);
  const jobs = core.state.code.pipelines.get(input.pipelineId)?.stages.flatMap((s) => s.jobs) ?? [];
  const [first, second] = jobs;
  const accounts = core.state.connections.catalogue;
  const [github, gitlab] = [accounts.get('github'), accounts.get('gitlab')];
  if (!repo || !first || !second || !github || !gitlab) throw new Error('missing seed');
  gitlab.view.accounts = github.view.accounts;
  repo.host = 'gitlab';
  first.status = 'success';
  second.status = 'skipped';
  await expect(code.rerunChecks({ repoId, ids: [second.id] })).rejects.toMatchObject({
    code: 'forge.action_unsupported',
  });
  await code.rerunChecks({ repoId, ids: [first.id, second.id], failedOnly: false });
  expect([first.status, second.status]).toEqual(['queued', 'skipped']);
});
it('L20 §5.9 / R4077: the mock starts no fix when no selected check has a log', async () => {
  const core = setup();
  const [check] = core.state.code.pulls.get(prKey(repoId, subject.number))?.checks ?? [];
  if (!check) throw new Error('missing seed');
  Object.assign(check, { id: 'check:9', status: 'failure' });
  await expect(
    core.client.code.fixChecks({ ...subject, checkIds: ['check:9'] }),
  ).rejects.toMatchObject({ code: 'forge.log_unavailable' });
});
