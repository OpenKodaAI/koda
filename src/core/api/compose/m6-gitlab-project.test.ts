import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture, turn, POLL } from './m4-fixture';
import { expect, it } from 'vitest';
import { z } from 'zod';
import {
  gitLabProject,
  mergeRequest,
  deliveryPeer,
  firstLine,
  lastLine,
} from './m6-gitlab-project-fixture';
import { branch } from './m6-native-gitlab-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

const at = '2026-01-01T00:00:00Z';
const author = { username: 'tester' };
const mrPath = '/merge_requests/3';
const discussions = mrPath + '/discussions';
const path = 'a.md';
const message = z.object({ body: z.string() });
const inline = message.extend({
  position: z.object({
    head_sha: z.string(),
    base_sha: z.string(),
    start_sha: z.string(),
    new_path: z.string(),
    new_line: z.number(),
  }),
});

function reviewPeer() {
  let hash = '';
  let resolved = false;
  const notes: Record<string, unknown>[] = [];
  const writes: string[] = [];
  const thread = () => ({ id: 'topic', notes: notes.map((note) => ({ ...note, resolved })) });
  async function write(req: Request, route: string) {
    writes.push(req.method + ' ' + route);
    const payload: unknown = await req.json();
    if (route === discussions && req.method === 'POST') {
      const parsed = inline.parse(payload);
      expect(parsed.position).toMatchObject({
        head_sha: hash,
        base_sha: hash,
        start_sha: hash,
        new_path: path,
        new_line: 2,
      });
      notes.push({ id: 61, author, created_at: at, ...parsed });
      return Response.json(thread(), { status: 201 });
    }
    if (route === discussions + '/topic/notes' && req.method === 'POST') {
      const reply = { id: 62, author, created_at: at, ...message.parse(payload) };
      notes.push(reply);
      return Response.json(reply, { status: 201 });
    }
    if (route === discussions + '/topic' && req.method === 'PUT') {
      resolved = z.object({ resolved: z.boolean() }).parse(payload).resolved;
      return Response.json(thread());
    }
    return new Response(null, { status: 405 });
  }
  function reply(req: Request, route: string) {
    if (req.method !== 'GET') return write(req, route);
    const pull = {
      ...mergeRequest(hash),
      diff_refs: { head_sha: hash, base_sha: hash, start_sha: hash },
    };
    if (route === '/merge_requests') return Response.json([pull]);
    if (route === mrPath) return Response.json(pull);
    if (route === mrPath + '/approvals') return Response.json({ approved: false, approved_by: [] });
    if (route === mrPath + '/diffs')
      return Response.json([{ old_path: path, new_path: path, diff: '@@ -1 +1,2 @@\n a\n+b' }]);
    if (route === discussions) return Response.json(notes.length ? [thread()] : []);
    return new Response(null, { status: 404 });
  }
  return {
    reply,
    writes,
    head(value: string) {
      hash = value;
    },
  };
}

it.each(['sha1', 'sha256'] as const)(
  'L20 §5.8: compose GitLab %s review, reply, resolution and stale line refusal',
  async (format) => {
    const peer = reviewPeer();
    const { code, repoId, git } = await gitLabProject(desktop, format, peer.reply);
    const sha = await git('rev-parse', 'HEAD');
    peer.head(sha);
    const subject = { repoId, number: 3 };
    expect((await code.listPulls({ repoId, state: 'open' })).items).toMatchObject([
      { number: 3, headSha: sha },
    ]);
    expect(await code.getPull(subject)).toMatchObject({ headSha: sha, commentCount: 0 });
    expect((await code.pullFiles(subject)).items).toMatchObject([{ path, added: 1, removed: 0 }]);
    const diff = await code.pullDiff({ ...subject, path });
    expect(diff.hunks[0]?.lines).toContainEqual(
      expect.objectContaining({ kind: 'add', newNumber: 2, content: 'b' }),
    );
    const pos = { ...subject, path, side: 'new' as const, body: 'Why here?' };
    await expect(code.addReviewComment({ ...pos, line: 11 })).rejects.toMatchObject({
      code: 'forge.line_outdated',
    });
    expect(peer.writes).toEqual([]);
    const { value } = await code.addReviewComment({ ...pos, line: 2 });
    expect(value).toMatchObject({ threadId: 'topic', line: 2, side: 'new', body: pos.body });
    const thread = { ...subject, threadId: 'topic' };
    await code.replyThread({ ...thread, body: 'Explanation' });
    expect((await code.pullTimeline(subject)).items).toMatchObject([
      { threadId: 'topic', body: pos.body, replies: [{ body: 'Explanation' }] },
    ]);
    expect((await code.resolveThread({ ...thread, resolved: true })).value.resolved).toBe(true);
    expect((await code.pullTimeline(subject)).items).toMatchObject([
      { threadId: 'topic', resolved: true },
    ]);
    expect((await code.getPull(subject)).commentCount).toBe(2);
    expect(peer.writes).toEqual([
      'POST ' + discussions,
      'POST ' + discussions + '/topic/notes',
      'PUT ' + discussions + '/topic',
    ]);
  },
);

it.each(['sha1', 'sha256'] as const)(
  'L20 §5.9: compose GitLab %s issues, job logs and resume by byte offset',
  async (format) => {
    const peer = deliveryPeer();
    const { code, repoId, git } = await gitLabProject(desktop, format, peer.reply);
    const sha = await git('rev-parse', 'HEAD');
    peer.head(sha);
    expect((await code.listIssues({ repoId, state: 'open' })).items).toMatchObject([
      { number: 23, state: 'open', commentCount: 1 },
    ]);
    expect(await code.getIssue({ repoId, number: 23 })).toMatchObject({
      number: 23,
      assignmentAvailable: true,
      comments: [{ body: 'Reproducible' }],
    });
    const input = { repoId, pipelineId: '25' };
    const { items } = await code.listPipelines({ repoId, branch });
    expect(items).toMatchObject([{ id: '25', branch, commitSha: sha, status: 'failure' }]);
    const detail = await code.getPipeline(input);
    expect(detail.attemptKey).toMatch(/^[a-f0-9]{64}$/);
    expect(items[0]?.attemptKey).toBe(detail.attemptKey);
    expect(detail).toMatchObject({
      commitSha: sha,
      stages: [{ name: 'Test', jobs: [{ id: '41', status: 'failure' }] }],
    });
    peer.retry();
    const next = await code.getPipeline(input);
    expect(next).toEqual({ ...detail, attemptKey: expect.any(String) });
    expect(next.attemptKey).not.toBe(detail.attemptKey);
    const log = { repoId, jobId: '41' };
    const events = [];
    for await (const frame of await code.jobLog(log)) events.push(frame);
    const text = firstLine + lastLine;
    const after = Buffer.byteLength(text);
    expect(events[0]).toMatchObject({ type: 'items', items: [{ offset: 0, text }], cursor: after });
    expect(events.at(-1)).toMatchObject({ type: 'end', reason: 'completed' });
    const boundary = Buffer.byteLength(firstLine);
    const remaining = [];
    for await (const frame of await code.jobLog({ ...log, after: boundary })) remaining.push(frame);
    expect(remaining).toMatchObject([
      { type: 'items', items: [{ offset: boundary, text: lastLine }], cursor: after },
      { type: 'items', items: [{ done: true }], cursor: after },
      { type: 'end', reason: 'completed' },
    ]);
    const resumed = [];
    for await (const frame of await code.jobLog({ ...log, after })) resumed.push(frame);
    expect(resumed[0]).toMatchObject({ type: 'items', items: [{ done: true }], cursor: after });
    expect(resumed.at(-1)).toMatchObject({ type: 'end', reason: 'completed' });
    const outdated = [];
    for await (const frame of await code.jobLog({ ...log, after: after + 1 })) outdated.push(frame);
    expect(outdated).toMatchObject([{ type: 'resync', head: 0 }]);
  },
);

it.each(['sha1', 'sha256'] as const)(
  'L20 AC 14, L20 AC 15: dispatch a %s explanation once and keep repairs separate',
  async (format) => {
    const peer = deliveryPeer();
    const { app, code, repoId, git } = await gitLabProject(
      () => desktop(Date.parse('2026-02-01T00:00:00Z')),
      format,
      peer.reply,
    );
    peer.head(await git('rev-parse', 'HEAD'));
    const pipeline = { repoId, pipelineId: '25' };
    const input = { ...pipeline, jobId: '41' };
    await expect(code.explainFailure(input)).rejects.toMatchObject({ code: 'code.no_agent' });
    const { agent } = await app.chat();
    await code.updateProject({ repoId, ciAgentId: agent.id });
    const runs = () =>
      app.db
        .prepare(
          'select r.id,r.session_id,r.purpose,r.agent_id,r.permission_mode,c.hidden,t.state from runs r join conversations c on c.id=r.conversation_id join session_taint t on t.session_id=r.session_id where r.agent_id=? order by r.id',
        )
        .all(agent.id);
    expect(runs()).toEqual([]);
    await app.load([turn([{ text: 'Fixture diagnosis' }])]);
    const { value } = await code.explainFailure(input);
    expect((await code.explainFailure(input)).value).toEqual(value);
    const state = () =>
      app.db
        .prepare('select state from pipeline_explanations where id=?')
        .pluck()
        .get(value.explanationId);
    await expect
      .poll(() => {
        app.clock.advance(0);
        return state();
      }, POLL)
      .not.toBe('running');
    expect(state()).toBe('done');
    const stream = await code.explanation(value);
    expect((await stream.next()).value).toMatchObject({
      type: 'items',
      items: [{ state: 'done', summaryDelta: 'Fixture diagnosis' }],
    });
    expect((await stream.next()).value).toMatchObject({ type: 'end', reason: 'completed' });
    expect((await code.getPipeline(pipeline)).failureSummary).toBe('Fixture diagnosis');
    expect((await code.explainFailure(input)).value).toEqual(value);
    expect(runs()).toMatchObject([
      { purpose: 'explain-failure', permission_mode: 'plan', hidden: 1, state: 'tainted' },
    ]);
    await app.load([turn([{ text: 'Fixture repair' }])]);
    const { value: fix } = await code.fixChecks({ ...pipeline, checkIds: [input.jobId] });
    await app.waitForRun(fix.runId);
    const all = runs();
    expect(all).toHaveLength(2);
    expect(all).toContainEqual(
      expect.objectContaining({
        id: fix.runId,
        session_id: fix.sessionId,
        purpose: 'chat',
        hidden: 0,
        state: 'tainted',
      }),
    );
    expect(JSON.stringify(await app.calls())).toContain('failed: ação');
  },
);
