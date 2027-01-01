import { expect } from 'vitest';
import { type Desktop, turn } from './m4-fixture';
import { gitLabProject, mergeRequest } from './m6-gitlab-project-fixture';
import { branch } from './m6-native-gitlab-fixture';

const path = 'a.md';
const number = 3;
export const pull = '/merge_requests/3';
const position = { path, line: 2, side: 'new' as const };

export async function createFeedback(
  desktop: () => Promise<Desktop>,
  format: 'sha1' | 'sha256' = 'sha256',
) {
  let hash = '',
    source: string = branch,
    base = 'main',
    loaded = false,
    baseSha = '',
    startSha = '';
  let retarget = () => false;
  let acceptInline: 'retarget' | 'approve' | undefined;
  const reviews: string[] = [];
  let change = () => {};
  const writes: string[] = [];
  const p = await gitLabProject(desktop, format, (req, route) => {
    if (req.method !== 'GET') {
      writes.push(route);
      reviews.push(route.slice(pull.length));
      if (acceptInline === 'approve' && route === pull + '/approve')
        return Response.json({ approved_by: [{ user: { username: 'tester' } }] });
      if (acceptInline === 'approve' && route === pull + '/notes') return Response.json({ id: 88 });
      if (acceptInline && route === pull + '/discussions') {
        if (acceptInline === 'retarget') base = 'release';
        return Response.json({
          id: 'published',
          notes: [
            {
              id: 62,
              author: { username: 'tester' },
              created_at: '2026-01-01T00:00:00Z',
              body: 'sent',
              position: { new_line: 2, new_path: path },
            },
          ],
        });
      }
      return new Response(null, { status: 405 });
    }
    if (route === pull && retarget()) base = 'release';
    if (route === pull && writes.length) reviews.push('check');
    const mr = {
      ...mergeRequest(hash),
      ...(acceptInline === 'approve' ? { author: { id: 74, username: 'contributor' } } : {}),
      diff_refs: { head_sha: hash, base_sha: baseSha || hash, start_sha: startSha || hash },
      source_branch: source,
      target_branch: base,
      title: loaded ? 'Edited title' : 'Topic',
    };
    if (route === '/merge_requests') return Response.json([mr]);
    if (route === pull) return Response.json(mr);
    if (route === pull + '/approvals') return Response.json({ approved: false, approved_by: [] });
    if (route === pull + '/discussions')
      return Response.json([
        {
          id: 'thread',
          notes: [
            {
              id: 61,
              author: { username: 'tester' },
              created_at: mr.created_at,
              body: 'remote feedback',
              position: { new_line: 2, new_path: path },
            },
          ],
        },
      ]);
    if (route === pull + '/diffs') {
      change();
      loaded = true;
      return Response.json([
        { old_path: path, new_path: path, diff: '@@ -1,2 +1,3 @@\n a\n+new line\n c' },
      ]);
    }
    return new Response(null, { status: 404 });
  });
  const { app, code, repoId, tree } = p;
  const head = await p.git('rev-parse', 'HEAD');
  hash = head;
  const changed = (head.startsWith('a') ? 'b' : 'a').repeat(head.length);
  const { agent } = await app.chat();
  app.db
    .prepare(
      'insert into koda_pulls(repo_id,number,branch,worktree_id,agent_id,created_at) values(?,?,?,?,?,?)',
    )
    .run(repoId, number, branch, tree.id, agent.id, app.clock.now());
  const scope = 'pr:' + repoId + '#' + number;
  const subject = { repoId, number };
  const list = await code.listPulls({ repoId, state: 'open' });
  expect(list.items).toMatchObject([{ headSha: head, number }]);
  const note = async (body: string) => (await code.addNote({ scope, ...position, body })).value;
  const send = (id: string) => code.sendNotes({ scope, noteIds: [id] });
  const remote = () => code.sendCommentsToAgent({ ...subject, commentIds: ['61', '61'] });
  const inline = () => code.addReviewComment({ ...subject, ...position, body: 'Inline feedback' });
  const publish = (id: string) =>
    code.submitReview({ ...subject, action: 'comment', body: 'Review', notes: [id] });
  const review = () => code.requestReview({ ...subject, reviewer: { agentId: agent.id } });
  const saved = () => code.listNotes({ scope });
  const runs = () => app.db.prepare('select id from runs where agent_id=?').pluck().all(agent.id);
  const messages = () =>
    app.db.prepare("select text from messages where author_kind='user' order by ord").pluck().all();
  await app.load([turn([{ text: 'Feedback accepted' }])]);
  return {
    head,
    note,
    send,
    remote,
    inline,
    publish,
    review,
    saved,
    runs,
    messages,
    writes,
    app,
    repoId,
    advance: () => {
      hash = changed;
    },
    afterInline: () => {
      acceptInline = 'retarget';
    },
    approve: async (id: string, body?: string) => {
      acceptInline = 'approve';
      await code.submitReview({
        ...subject,
        action: 'approve',
        ...(body ? { body } : {}),
        notes: [id],
      });
      return reviews;
    },
    afterReview: () => {
      retarget = () => runs().length > 0;
    },
    during: (kind: 'head' | 'source' | 'target' | 'base' | 'start') => {
      change = () => {
        if (kind === 'base') baseSha = changed;
        if (kind === 'start') startSha = changed;
        if (kind === 'head') hash = changed;
        if (kind === 'source') source = 'other-topic';
        if (kind === 'target') base = 'stable';
      };
    },
  };
}
