import * as z from 'zod';
import { InlineCommentShape } from '@koda/contracts/entities/code';
import type { KodaInputs } from '@koda/contracts/rpc';
import type { ReviewCommentView } from '@koda/contracts/entities/forge';
import { savePull } from './cache';
import type { Client } from './client';
import { fail, id, oid, parse, row, rows, segment, text, type Row } from './protocol';
import { rawPull, present, branches } from './pulls';
import { comment, timeline } from './reviews';
import { decide, decided, ownNotes, participant, postOnce } from './posts';
import { files, context } from './diff';
import { readReview, reviewedFiles, type ReviewRevision } from './revisions';
type Code = KodaInputs['code'];
const inline = z.object(InlineCommentShape);
type Note = z.infer<typeof inline>;
function position(c: Client, v: Row, note: Note) {
  const { path, line, body, side } = note;
  const left = side === 'old';
  if (c.gh)
    return { body, path, line, side: left ? 'LEFT' : 'RIGHT', commit_id: branches(c, v).headSha };
  if (c.bb) return { content: { raw: body }, inline: { path, [left ? 'from' : 'to']: line } };
  const refs = row(v.diff_refs);
  if (refs.head_sha !== v.sha) fail('forge.head_changed');
  return {
    body,
    position: {
      position_type: 'text',
      base_sha: oid(c.t, refs.base_sha),
      start_sha: oid(c.t, refs.start_sha),
      head_sha: oid(c.t, refs.head_sha),
      old_path: path,
      new_path: path,
      [left ? 'old_line' : 'new_line']: line,
    },
  };
}
async function post(c: Client, n: number, v: Row, note: Note) {
  const path = c.pulls + '/' + n + (c.gl ? '/discussions' : '/comments');
  const payload = position(c, v, note);
  const same = (r: ReviewCommentView) =>
    r.path === note.path && r.side === note.side && r.line === note.line && r.body === note.body;
  return postOnce(
    c,
    path,
    payload,
    () => ownNotes(c, n, same),
    (response) => {
      const result = c.gl
        ? comment(rows(response.notes)[0] ?? fail(), id(response.id))
        : comment(response);
      if (!same(result)) fail('forge.line_outdated');
      return result;
    },
  );
}
export async function inlineNote(c: Client, i: Code['addReviewComment']) {
  const { raw: v, revision } = await readReview(c, i.number);
  context(await reviewedFiles(c, i.number, revision), i);
  return post(c, i.number, v, i);
}
export async function thread(
  c: Client,
  i: Code['resolveThread'] | Code['replyThread'],
  expectedRoot?: string,
) {
  const path = c.pulls + '/' + i.number;
  const item =
    (await timeline(c, i.number)).items.find((r) => r.threadId === i.threadId) ??
    fail('forge.not_found');
  if (expectedRoot && item.id !== expectedRoot) fail('forge.not_found');
  const root = segment(item.id);
  const discussion = path + '/discussions/' + segment(i.threadId);
  if ('body' in i) {
    const { body } = i;
    const own = async () =>
      (item.replies ?? []).filter((r) => r.author.name === c.t.handle && r.body === body);
    return postOnce(
      c,
      c.gl
        ? discussion + '/notes'
        : c.bb
          ? path + '/comments'
          : path + '/comments/' + root + '/replies',
      c.bb ? { content: { raw: body }, parent: { id: Number(root) } } : { body },
      own,
      (result) => comment(result, i.threadId),
    );
  }
  return resolve(c, i, item, path + '/comments/' + root, discussion);
}
async function resolve(
  c: Client,
  i: Code['resolveThread'],
  item: ReviewCommentView,
  note: string,
  discussion: string,
) {
  const settled = { ...item, resolved: i.resolved };
  const done = () => (item.resolved === i.resolved ? ('done' as const) : ('absent' as const));
  if (c.gh) {
    const verb = i.resolved ? 'resolveReviewThread' : 'unresolveReviewThread';
    const query = 'mutation($id:ID!){' + verb + '(input:{threadId:$id}){thread{isResolved}}}';
    const variables = { id: i.threadId.split(':')[0] };
    const write = { path: '@graphql', method: 'POST', body: { query, variables } };
    if (await c.receipts.settle(write, done, 'set')) return settled;
    const data = await c.graph(query, variables);
    if (row(row(data[verb]).thread).isResolved !== i.resolved) fail();
    return settled;
  }
  const write = c.gl
    ? { path: discussion, method: 'PUT', body: { resolved: i.resolved } }
    : { path: note + '/resolve', method: i.resolved ? 'POST' : 'DELETE', body: undefined };
  if (await c.receipts.settle(write, done, 'set')) return settled;
  const response = await c.write(write.path, write.body, write.method);
  if (c.gl && rows(row(response).notes)[0]?.resolved !== i.resolved) fail();
  return settled;
}
async function requestGitLabChanges(c: Client, n: number, note: string | undefined) {
  const path = c.pulls + '/' + n + '/draft_notes/bulk_publish';
  const body = { ids: [], reviewer_state: 'requested_changes', note };
  const sent = await c.receipts.settle(
    { path, method: 'POST', body },
    async (first) => {
      const own = await ownNotes(c, n, (r) => r.body === note);
      return own.some((r) => first.includes(r.at)) ? 'done' : 'absent';
    },
    'event',
  );
  if (sent) return;
  const published = row(await c.write(path, body));
  if (published.reviewer_state !== 'requested_changes') fail('forge.action_unsupported');
}
const noteSchema = inline.extend({
  id: z.string(),
  commit_sha: z.string().nullable(),
  author_kind: z.literal('human'),
});
export async function submit(
  c: Client,
  i: Code['submitReview'],
  expected?: ReviewRevision | string,
) {
  const n = i.number,
    path = c.pulls + '/' + n;
  const { raw: v, revision } = await readReview(c, n, expected);
  const p = present(c, v);
  const author = row(v.user ?? v.author);
  if (
    i.action === 'approve' &&
    (p.author.name.toLowerCase() === c.t.handle.toLowerCase() ||
      (c.t.userId && id(author.uuid ?? author.id) === c.t.userId))
  )
    fail('forge.cannot_review_own');
  if (c.gl && i.action === 'request-changes') {
    const version = text(row(await c.get('@/api/v4/version')).version);
    const [major, minor] = version.split('.').map(Number);
    if (!(
      major !== undefined &&
      minor !== undefined &&
      (major > 19 || (major === 19 && minor >= 7))
    ))
      fail('forge.action_unsupported');
  }
  const notes = [...new Set(i.notes)].map((key) => {
    const value = c.d.db.conn
      .prepare('select * from review_notes where scope=? and id=? and sent_at is null')
      .get('pr:' + p.repoId + '#' + n, key);
    const note = parse(noteSchema, value);
    if (note.commit_sha && note.commit_sha !== p.headSha) fail('forge.line_outdated');
    return note;
  });
  if (notes.length) {
    const list = await files(c, n);
    for (const note of notes) context(list, note);
  }
  for (const note of notes) {
    await readReview(c, n, revision);
    await post(c, n, v, note);
    c.d.db.write(({ conn }) =>
      conn.prepare('update review_notes set sent_at=? where id=?').run(c.d.clock.now(), note.id),
    );
  }
  if (c.gh) {
    const event = { approve: 'APPROVE', comment: 'COMMENT', 'request-changes': 'REQUEST_CHANGES' }[
      i.action
    ];
    if (i.body || !notes.length || i.action !== 'comment') {
      if (notes.length) await readReview(c, n, revision);
      const review = (
        {
          approve: 'approved',
          comment: 'commented',
          'request-changes': 'changes-requested',
        } as const
      )[i.action];
      const same = (r: ReviewCommentView) => r.review === review && r.body === (i.body ?? '');
      const result = await postOnce(
        c,
        path + '/reviews',
        { event, body: i.body, commit_id: p.headSha },
        () => ownNotes(c, n, same),
        (value) => (value.commit_id === p.headSha ? comment(value) : fail()),
      );
      if (result.review !== review) fail();
      p.comments.push(result);
    }
  } else {
    if (i.body && !(c.gl && i.action === 'request-changes')) {
      if (notes.length) await readReview(c, n, revision);
      const text = i.body;
      await postOnce(
        c,
        path + (c.gl ? '/notes' : '/comments'),
        c.gl ? { body: text } : { content: { raw: text } },
        () => ownNotes(c, n, (r) => !r.path && r.body === text),
        // The final read of the pull shows the body. Its answer decides nothing.
        () => undefined,
      );
    }
    if (i.action !== 'comment') {
      await readReview(c, n, revision);
      if (c.gl && i.action === 'request-changes') {
        await requestGitLabChanges(c, n, i.body);
      } else await decide(c, path, v, i.action === 'approve', p.headSha);
    }
  }
  const final = await rawPull(c, n);
  if (c.bb && i.action !== 'comment') {
    const author = participant(c, final);
    if (!author || !decided(c, author, i.action === 'approve')) fail('forge.action_unsupported');
  }
  const result = present(c, final);
  result.comments = p.comments;
  savePull(c, result);
  return result;
}
