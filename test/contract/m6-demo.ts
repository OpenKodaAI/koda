import { expect } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';

const expectCode = (promise: Promise<unknown>, code: string) =>
  expect(promise).rejects.toMatchObject({ code });
export async function demo(client: KodaClient) {
  const { code } = client;
  const { items } = await code.listRepos({});
  const repo = items.find((r) => r.host === 'github');
  const tree = repo?.worktrees.find((t) => t.primary);
  const agent = (await client.agents.list({})).items.find((a) => a.name === 'Rune');
  if (!repo || !tree || !agent) throw new Error('missing Code fixtures');
  const repoId = repo.id;
  const agentId = agent.id;
  const worktreeId = tree.id;
  const subject = { repoId, number: 412 };
  await code.updateProject({ repoId, ciAgentId: agentId, reviewerAgentId: agentId });
  return { code, subject, agentId, worktreeId, repoId };
}
export function addedPosition(diff: Awaited<ReturnType<KodaClient['code']['diff']>>) {
  const line = diff.hunks.flatMap((h) => h.lines).find((l) => l.kind === 'add')?.newNumber;
  if (!line) throw new Error('missing changed line');
  return { path: diff.path, line, side: 'new' } as const;
}
export async function demoReviews(client: KodaClient) {
  const { code, subject, repoId } = await demo(client);
  expect((await code.forgeStatus({ repoId })).state).toBe('ok');
  const pulls = await code.listPulls({ repoId, state: 'open' });
  expect(pulls.items.find((p) => p.number === subject.number)?.comments.length).toBeLessThanOrEqual(
    3,
  );
  for (const row of pulls.items) for (const c of row.checks) expect(c).not.toHaveProperty('log');
  const pull = await code.getPull(subject);
  const scope = 'pr:' + repoId + '#' + subject.number;
  const { items: files } = await code.pullFiles(subject);
  const path = files[0]?.path;
  if (!path) throw new Error('missing pull files');
  const diff = await code.pullDiff({ ...subject, path });
  const pos = addedPosition(diff);
  const { value: comment } = await code.addReviewComment({ ...subject, ...pos, body: 'Why here?' });
  const thread = { ...subject, threadId: comment.threadId ?? '' };
  await code.replyThread({ ...thread, body: 'Inline answer' });
  expect((await code.resolveThread({ ...thread, resolved: true })).value.resolved).toBe(true);
  const first = await code.addNote({ scope, ...pos, body: 'Publish me' });
  const second = await code.addNote({ scope, ...pos, body: 'Keep private' });
  await code.submitReview({
    ...subject,
    action: 'comment',
    notes: [first.value.id],
    body: 'Checked',
  });
  const { items: timeline } = await code.pullTimeline(subject);
  expect(timeline.find((c) => c.id === comment.id)).toMatchObject({
    resolved: true,
    replies: [{ body: 'Inline answer' }],
  });
  expect(timeline.some((c) => c.body === first.value.body)).toBe(true);
  expect(timeline.some((c) => c.body === second.value.body)).toBe(false);
  expect((await code.listNotes({ scope })).some((n) => n.id === second.value.id)).toBe(true);
  expect((await code.getPull(subject)).commentCount).toBe(timeline.length);
  const sent = await code.sendCommentsToAgent({ ...subject, commentIds: [comment.id] });
  expect(sent.value.sessionId).toMatch(/^ses_/);
  const updated = await code.requestReview({ ...subject, reviewer: { login: 'sam' } });
  expect(updated.value.reviewers).toContainEqual({ name: 'sam', state: 'pending' });
  const stale = { ...subject, method: 'squash', expectedHeadSha: '0'.repeat(40) } as const;
  await expectCode(code.merge(stale), 'forge.head_changed');
  await expectCode(code.merge({ ...stale, expectedHeadSha: pull.headSha }), 'forge.not_mergeable');
  const ready = await code.getPull({ repoId, number: 418 });
  const merge = { repoId, number: ready.number, method: 'squash' } as const;
  expect((await code.setAutoMerge({ ...merge, enabled: true })).value.autoMerge).toBe(true);
  expect((await code.merge({ ...merge, expectedHeadSha: ready.headSha })).value.state).toBe(
    'merged',
  );
  const cleanup = {
    repoId,
    number: ready.number,
    expectedHeadSha: ready.headSha,
    expectedSourceBranch: ready.sourceBranch,
    acceptNonAtomicHead: true,
  } as const;
  await expectCode(
    code.deleteMergedBranch({ ...cleanup, expectedSourceBranch: 'wrong-head' }),
    'forge.head_changed',
  );
  expect((await code.deleteMergedBranch(cleanup)).value.ok).toBe(true);
}
export async function demoPipelines(client: KodaClient) {
  const { code, repoId, agentId } = await demo(client);
  const pipelines = await code.listPipelines({ repoId });
  for (const p of pipelines.items)
    for (const stage of p.stages)
      for (const job of stage.jobs) expect(job).not.toHaveProperty('log');
  const listed = pipelines.items.find((p) => p.status === 'failure');
  if (!listed) throw new Error('missing failed pipeline');
  const pipelineId = listed.id;
  const input = { repoId, pipelineId };
  const failed = await code.getPipeline(input);
  expect(failed.attemptKey).toMatch(/^[a-f0-9]{64}$/);
  expect(listed.attemptKey).toBe(failed.attemptKey);
  const job = failed.stages.flatMap((s) => s.jobs).find((j) => j.status === 'failure');
  if (!job?.log) throw new Error('missing log');
  const stream = await code.jobLog({ repoId, jobId: job.id });
  const frames = [];
  for await (const frame of stream) frames.push(frame);
  expect(frames[0]).toMatchObject({ type: 'items', items: [{ offset: 0, text: job.log }] });
  expect(frames.at(-1)).toEqual({ type: 'end', reason: 'completed' });
  const after = new TextEncoder().encode(job.log).byteLength;
  const resumed = await code.jobLog({ repoId, jobId: job.id, after });
  const iter = resumed[Symbol.asyncIterator]();
  expect((await iter.next()).value).toMatchObject({
    type: 'items',
    items: [{ done: true }],
    cursor: after,
  });
  await iter.return?.();
  const explanation = await code.explainFailure(input);
  expect((await code.explainFailure(input)).value).toEqual(explanation.value);
  const report = [];
  for await (const frame of await code.explanation(explanation.value)) {
    if (frame.type === 'items') report.push(...frame.items);
  }
  expect(report.at(-1)?.state).toBe('done');
  expect(report.map((e) => e.summaryDelta).join('')).toEqual(
    (await code.getPipeline(input)).failureSummary,
  );
  const fix = await code.fixChecks({ ...input, agentId, checkIds: [job.id] });
  expect((await client.runs.get({ id: fix.value.runId })).sessionId).toBe(fix.value.sessionId);
  await code.rerunChecks({ repoId, ids: [job.id], failedOnly: true });
  const next = await code.getPipeline(input);
  expect(next.status).toBe('queued');
  expect(next.attemptKey).toMatch(/^[a-f0-9]{64}$/);
  expect(next.attemptKey).not.toBe(failed.attemptKey);
  expect(next.failureSummary).toBeUndefined();
  await code.cancelPipeline(input);
  expect(await code.getPipeline(input)).toMatchObject({
    status: 'cancelled',
    attemptKey: next.attemptKey,
  });
  await code.dispatchWorkflow({ repoId, workflow: 'CI', ref: 'main', inputs: { fast: true } });
  await code.refreshForge({ repoId, resource: 'pipelines' });
  expect((await code.listPipelines({ repoId, branch: 'main' })).items[0]).toMatchObject({
    trigger: 'manual',
    status: 'queued',
  });
}
export async function demoIssues(client: KodaClient) {
  const { code, repoId, agentId } = await demo(client);
  const issue = (await code.listIssues({ repoId, state: 'open' })).items.find(
    (row) => !row.assigneeAgentId,
  );
  if (!issue) throw new Error('missing issue');
  const input = { repoId, number: issue.number };
  expect(await code.getIssue(input)).toMatchObject({ assignmentAvailable: true });
  const assigned = await code.assignIssue({ ...input, agentId });
  expect((await code.getIssue(input)).assigneeAgentId).toEqual(agentId);
  const { worktreeId } = assigned.value;
  const before = await code.sourceControl({ worktreeId });
  expect(before.branch).toContain(String(input.number));
  await code.push({ worktreeId, idempotencyKey: '01JM0CK0000000000000000061' });
  const { value: pr } = await code.createPull({
    worktreeId,
    title: 'Review issue',
    body: 'Changes',
    draft: true,
  });
  expect(pr.state).toBe('draft');
  const subject = { repoId, number: pr.number };
  expect((await code.updatePull({ ...subject, ready: true })).value.state).toBe('open');
  await expectCode(code.submitReview({ ...subject, action: 'approve' }), 'forge.cannot_review_own');
  expect((await code.getPull(subject)).author.kind).toBe('human');
}
