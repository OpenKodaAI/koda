import type { PullRequestView } from '@koda/contracts/entities/forge';
import { idSchema } from '@koda/contracts/schemas/ids';
import type { ForgeCheckoutPlan } from '../code';
import type { ForgeAction, ForgeToolResult } from './agent-ports';
import type { Subject } from './agent-subject';
import type { Client } from './client';
import { create } from './changes';
import { merge } from './merge';
import { inlineNote, submit, thread } from './notes';
import { comment } from './reviews';
import { detail, pulls, present } from './pulls';
import { readReview, reviewSource } from './revisions';
import { files } from './diff';
import { fail, parse } from './protocol';
import { ownNotes, postOnce } from './posts';
import { savePull } from './cache';

async function note(c: Client, a: Extract<ForgeAction, { kind: 'pr_comment' }>) {
  const { number, body, path, line } = a;
  if (path !== undefined && line !== undefined)
    return inlineNote(c, {
      repoId: parse(idSchema('rep'), c.t.repoId),
      number,
      path,
      line,
      body,
      side: 'new',
    });
  const endpoint = c.gh
    ? '/issues/' + number + '/comments'
    : c.pulls + '/' + number + (c.gl ? '/notes' : '/comments');
  return postOnce(
    c,
    endpoint,
    c.bb ? { content: { raw: body } } : { body },
    () => ownNotes(c, number, (r) => !r.path && r.body === body),
    comment,
  );
}

async function changed(c: Client, a: ForgeAction, s: Subject) {
  if (s?.kind !== 'pull') fail('forge.not_found');
  const target = { repoId: parse(idSchema('rep'), c.t.repoId), number: s.number };
  if (a.kind === 'pr_merge') {
    return merge(c, {
      ...target,
      method: a.method,
      expectedHeadSha: s.head,
      deleteBranch: false,
      ...(c.bb ? { acceptNonAtomicHead: true as const } : {}),
    });
  }
  if (a.kind === 'pr_review') {
    const item = await submit(c, { ...target, action: a.event, body: a.body, notes: [] }, s.head);
    if (item.headSha !== s.head) fail('forge.head_changed');
    return item;
  }
  if (a.kind !== 'pr_reply' && a.kind !== 'pr_comment') fail('forge.action_unsupported');
  return postComment(c, a, target, s.root);
}
async function postComment(
  c: Client,
  a: Extract<ForgeAction, { kind: 'pr_reply' | 'pr_comment' }>,
  target: Pick<PullRequestView, 'repoId' | 'number'>,
  root?: string,
) {
  const result =
    a.kind === 'pr_reply'
      ? await thread(c, { ...target, threadId: a.thread_id, body: a.body }, root)
      : await note(c, a);
  if (result.author.name !== c.t.handle || result.body !== a.body) fail();
  return result;
}
export async function pullAction(
  c: Client,
  a: ForgeAction,
  s: Subject,
  w: ForgeCheckoutPlan,
  agentId: string,
): Promise<ForgeToolResult> {
  switch (a.kind) {
    case 'pr_list':
      return { output: await pulls(c, a.state) };
    case 'pr_get':
      return { output: await detail(c, a.number) };
    case 'pr_diff': {
      const { revision } = await reviewSource(c, a.number);
      const diff = await files(c, a.number);
      const { raw } = await readReview(c, a.number, revision);
      const latest = present(c, raw);
      savePull(c, latest);
      return { output: { headSha: latest.headSha, files: diff } };
    }
    case 'pr_create': {
      const item = await create(
        c,
        {
          worktreeId: parse(idSchema('wtr'), w.worktreeId),
          title: a.title,
          body: a.body,
          draft: a.draft,
          base: a.base,
        },
        { agentId, branch: w.branch, headSha: w.headSha ?? fail('forge.head_changed') },
      );
      return {
        output: { number: item.number, draft: a.draft },
        blocks: [{ type: 'pull-request', repoId: item.repoId, number: item.number }],
      };
    }
    default:
      await changed(c, a, s);
      return { output: { accepted: true } };
  }
}
