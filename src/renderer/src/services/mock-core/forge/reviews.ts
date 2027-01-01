import type { PullRequestView, ReviewCommentView } from '@koda/contracts/entities/forge';
import type { MockContext } from '../handlers/types';
import { fail, result } from '../kernel';
import { change, prKey, type Handlers } from '../code/shared';
import { sendFeedback } from '../code/feedback';
import { selected } from '../code/notes';
import { files, pull, timeline } from './lists';
import { changed } from './pulls';

type Position = { path: string; line: number; side: 'old' | 'new'; body: string };
function note(ctx: MockContext, body: string): ReviewCommentView {
  return {
    id: ctx.kernel.newId('rvn'),
    author: { kind: 'human', name: ctx.state.profile.name },
    body,
    at: ctx.kernel.iso(),
  };
}
function inline(
  ctx: MockContext,
  p: PullRequestView,
  { path, line, side, body }: Position,
): ReviewCommentView {
  const file = files(ctx, p).find((f) => f.path === path);
  const number = side === 'new' ? 'newNumber' : 'oldNumber';
  if (!file?.hunks.some((h) => h.lines.some((item) => item[number] === line)))
    fail('forge.line_outdated');
  return {
    ...note(ctx, body),
    path,
    line,
    side,
    threadId: ctx.kernel.newId('thread'),
    resolved: false,
  };
}
function thread(ctx: MockContext, p: PullRequestView, threadId: string) {
  return timeline(ctx, p).find((r) => r.threadId === threadId) ?? fail('forge.not_found');
}
export const reviewHandlers = {
  'code.addReviewComment': (i, ctx) => {
    const p = pull(ctx, i);
    const row = inline(ctx, p, i);
    timeline(ctx, p).push(row);
    return result(row, changed(ctx, p).changeSeq);
  },
  'code.replyThread': (i, ctx) => {
    const p = pull(ctx, i);
    const row = thread(ctx, p, i.threadId);
    const replies = (row.replies ??= []);
    if (replies.length >= 500) fail('forge.action_unsupported');
    const reply = { ...note(ctx, i.body), threadId: i.threadId };
    replies.push(reply);
    return result(reply, changed(ctx, p).changeSeq);
  },
  'code.resolveThread': (i, ctx) => {
    const p = pull(ctx, i);
    const row = thread(ctx, p, i.threadId);
    row.resolved = i.resolved;
    return result(row, changed(ctx, p).changeSeq);
  },
  'code.submitReview': (i, ctx) => {
    const p = pull(ctx, i);
    const name = ctx.state.profile.name;
    if (i.action === 'approve' && p.author.kind === 'human' && p.author.name === name)
      fail('forge.cannot_review_own');
    const rows = timeline(ctx, i);
    const notes = selected(ctx, prKey(p.repoId, p.number), i.notes ?? []);
    const comments = notes.map((n) => {
      if (n.commitSha && n.commitSha !== p.headSha) fail('forge.line_outdated');
      return inline(ctx, p, n);
    });
    const review = (
      { approve: 'approved', 'request-changes': 'changes-requested', comment: 'commented' } as const
    )[i.action];
    const reviewers = p.reviewers.filter((r) => r.name !== name);
    if (reviewers.length >= 500) fail('forge.action_unsupported');
    if (i.action !== 'comment') {
      p.reviewers = [...reviewers, { name, state: review }];
      p.reviewDecision = p.reviewers.some((r) => r.state === 'changes-requested')
        ? 'changes-requested'
        : 'approved';
    }
    rows.push(...comments);
    if (i.body || !notes.length || i.action !== 'comment')
      rows.push({ ...note(ctx, i.body ?? ''), review });
    for (const n of notes) ctx.state.code.notes.delete(n.id);
    return changed(ctx, p);
  },
  'code.requestReview': (i, ctx) => {
    const p = pull(ctx, i);
    if ('login' in i.reviewer) {
      const name = i.reviewer.login;
      const reviewers = p.reviewers.filter((r) => r.name !== name);
      if (reviewers.length >= 500) fail('forge.action_unsupported');
      p.reviewers = [...reviewers, { name, state: 'pending' }];
    } else {
      const agent = ctx.state.agent(i.reviewer.agentId);
      const body = files(ctx, p)
        .map((f) => f.path + ' (+' + f.added + ' −' + f.removed + ')')
        .join('\n');
      timeline(ctx, p).push({
        ...note(ctx, body.slice(0, 131072)),
        author: { name: agent.name, kind: 'agent', agentId: agent.id },
        review: 'commented',
      });
    }
    return changed(ctx, p);
  },
  'code.sendCommentsToAgent': (i, ctx) => {
    const p = pull(ctx, i);
    const all = timeline(ctx, i).flatMap((c) => [c, ...(c.replies ?? [])]);
    const comments = [...new Set(i.commentIds)].map(
      (id) => all.find((c) => c.id === id) ?? fail('forge.not_found'),
    );
    const { sessionId, worktreeId } = sendFeedback(ctx, p, comments);
    return result({ sessionId }, change(ctx, i.repoId, worktreeId));
  },
} satisfies Handlers;
