import { ReviewCommentSchema, type ReviewCommentView } from '@koda/contracts/entities/forge';
import { all, maxPages } from './pages';
import { fail, id, parse, row, rows, stamp, text, wrap, type Row } from './protocol';
import type { Client } from './client';
export function login(user: unknown) {
  const u = row(user);
  return text(u.login ?? u.username ?? u.nickname ?? u.display_name ?? u.uuid);
}
export function comment(v: Row, thread?: string, resolved?: boolean) {
  const user = row(v.user ?? v.author);
  const inline = v.position ? row(v.position) : v.inline ? row(v.inline) : v;
  const path = inline.new_path ?? inline.path;
  const left = inline.side === 'LEFT' || !!inline.old_line || !!inline.from;
  const line = inline.line ?? inline.old_line ?? inline.new_line ?? inline.from ?? inline.to;
  const review =
    v.state === 'APPROVED'
      ? 'approved'
      : v.state === 'CHANGES_REQUESTED'
        ? 'changes-requested'
        : v.state === 'COMMENTED'
          ? 'commented'
          : undefined;
  return parse(ReviewCommentSchema, {
    id: id(v.id),
    author: { name: login(user), kind: user.type === 'Bot' || user.bot ? 'bot' : 'human' },
    at: stamp(v.submitted_at ?? v.created_at ?? v.created_on),
    body: wrap(v.content ? row(v.content).raw : v.body),
    ...(path && line ? { path, line, side: left ? 'old' : 'new' } : {}),
    ...(thread ? { threadId: thread, resolved } : {}),
    ...(review ? { review } : {}),
  });
}
async function githubThreads(c: Client, n: number) {
  const [owner, name] = c.t.path.split('/');
  const threads = new Map<string, Row>();
  const visited = new Set<string | null>();
  let cursor: string | null = null;
  for (;;) {
    if (visited.has(cursor) || visited.size >= maxPages) fail();
    visited.add(cursor);
    const data = await c.graph(
      'query($owner:String!,$name:String!,$n:Int!,$cursor:String){repository(owner:$owner,name:$name){pullRequest(number:$n){reviewDecision autoMergeRequest{enabledAt} reviewThreads(first:100,after:$cursor){pageInfo{hasNextPage endCursor} nodes{id isResolved comments(first:1){nodes{databaseId}}}}}}}',
      { owner, name, n, cursor },
    );
    const p = row(row(data.repository).pullRequest);
    const page = row(p.reviewThreads);
    const nodes = rows(page.nodes);
    if (nodes.length > 100) fail();
    for (const t of nodes) {
      const first = rows(row(t.comments).nodes)[0];
      if (first) threads.set(id(first.databaseId), t);
    }
    const info = row(page.pageInfo);
    if (info.hasNextPage === false)
      return { threads, decision: p.reviewDecision, auto: !!p.autoMergeRequest };
    if (info.hasNextPage !== true) fail();
    cursor = text(info.endCursor);
  }
}
function replies(list: Row[], threads: Map<string, Row>, bb: boolean) {
  const out: ReviewCommentView[] = [];
  for (const v of list) {
    if (v.in_reply_to_id || v.parent || v.deleted) continue;
    const thread = threads.get(id(v.id));
    const key = bb ? id(v.id) : thread ? id(thread.id) + ':' + id(v.id) : undefined;
    const item = comment(v, key, bb ? !!v.resolution : !!thread?.isResolved);
    item.replies = list
      .filter(
        (r) => !r.deleted && String(r.parent ? row(r.parent).id : r.in_reply_to_id) === item.id,
      )
      .map((r) => comment(r, key));
    out.push(item);
  }
  return out;
}
export async function timeline(c: Client, n: number) {
  const path = c.pulls + '/' + n;
  if (c.gl) {
    const discussions = await all(c, path + '/discussions');
    const items: ReviewCommentView[] = [];
    for (const d of discussions) {
      const notes = rows(d.notes).filter((n) => !n.system);
      const first = notes.shift();
      if (first)
        items.push({
          ...comment(first, id(d.id), !!first.resolved),
          replies: notes.map((r) => comment(r, id(d.id))),
        });
    }
    return { items };
  }
  const list = await all(c, path + '/comments');
  if (c.bb) return { items: replies(list, new Map(), true) };
  const { threads, decision, auto } = await githubThreads(c, n);
  const items = [
    ...replies(list, threads, false),
    ...(await all(c, '/issues/' + n + '/comments')).map((v) => comment(v)),
    ...(await all(c, path + '/reviews')).filter((v) => v.submitted_at).map((v) => comment(v)),
  ];
  return { items: items.sort((a, b) => a.at.localeCompare(b.at)), decision, auto };
}
