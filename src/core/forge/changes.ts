import type { KodaInputs } from '@koda/contracts/rpc';
import { savePull } from './cache';
import { agent } from './target';
import type { Client } from './client';
import { fail, id, row, rows, text, type Row } from './protocol';
import { created, rawPull, project, present } from './pulls';
import { login } from './reviews';
import { all } from './pages';
import type { Write } from './receipts';
type Code = KodaInputs['code'];
export async function create(
  c: Client,
  i: Code['createPull'],
  expected?: { branch: string; headSha: string; agentId: string },
) {
  const { branch, headSha } = await c.d.pushed(i.worktreeId, c.signal);
  if (expected && (expected.branch !== branch || expected.headSha !== headSha))
    fail('forge.head_changed');
  const draft = i.draft ?? c.d.draftPrs();
  const config = await project(c);
  const base = i.base ?? text(c.bb ? row(config.mainbranch).name : config.default_branch);
  const body = c.gh
    ? { title: i.title, head: branch, base, body: i.body, draft }
    : c.gl
      ? {
          title: draft ? 'Draft: ' + i.title : i.title,
          description: i.body,
          source_branch: branch,
          target_branch: base,
        }
      : {
          title: i.title,
          description: i.body,
          draft,
          source: { branch: { name: branch } },
          destination: { branch: { name: base } },
        };
  let result: Row | undefined;
  await c.receipts.settle({ path: c.pulls, method: 'POST', body }, async (first) => {
    const matches = (await created(c, first)).filter((v) => {
      const item = present(c, v);
      return (
        item.author.name === c.t.handle &&
        item.sourceBranch === branch &&
        item.targetBranch === base &&
        item.headSha === headSha &&
        item.title === body.title &&
        item.body === i.body &&
        first.includes(v.created_at ?? v.created_on)
      );
    });
    result = matches[0];
    if (matches.length > 1) return 'unclear';
    return result ? 'done' : 'absent';
  });
  result ??= row(await c.write(c.pulls, body));
  const p = present(c, result);
  if (p.sourceBranch !== branch || p.headSha !== headSha || p.targetBranch !== base)
    fail('forge.head_changed');
  if (
    expected &&
    (p.author.name !== c.t.handle ||
      p.title !== body.title ||
      p.body !== i.body ||
      (p.state === 'draft') !== draft)
  )
    fail();
  c.check();
  c.d.db.write(({ conn }) =>
    conn
      .prepare(
        'insert into koda_pulls(repo_id,number,branch,worktree_id,agent_id,account_id,created_at) values(?,?,?,?,?,?,?)',
      )
      .run(
        c.t.repoId,
        p.number,
        branch,
        i.worktreeId,
        expected?.agentId ?? agent(c, i.worktreeId) ?? null,
        c.t.accountId,
        c.d.clock.now(),
      ),
  );
  const authored = present(c, result);
  savePull(c, authored);
  return authored;
}
/** Sets one absolute state. The caller has read the object, so a lost earlier copy may be repeated. */
async function assign(c: Client, write: Write) {
  await c.receipts.settle(write, () => 'absent', 'set');
  await c.write(write.path, write.body, write.method);
}
export async function update(c: Client, i: Code['updatePull']) {
  const v = await rawPull(c, i.number);
  const path = c.pulls + '/' + i.number;
  if (c.bb && i.state === 'open' && v.state !== 'OPEN') fail('forge.action_unsupported');
  const changes: Record<string, unknown> = {};
  if (i.title !== undefined) changes.title = i.title;
  if (i.body !== undefined) changes[c.gh ? 'body' : 'description'] = i.body;
  if (i.ready !== undefined && c.gl) {
    const title = text(i.title ?? v.title).replace(/^(?:Draft:|\[Draft\]|\(Draft\))\s*/i, '');
    changes.title = i.ready ? title : 'Draft: ' + title;
  }
  if (i.ready !== undefined && c.bb) changes.draft = !i.ready;
  if (i.state && c.gh) changes.state = i.state;
  if (i.state && c.gl) changes.state_event = i.state === 'open' ? 'reopen' : 'close';
  if (Object.keys(changes).length)
    await assign(c, { path, body: changes, method: c.gh ? 'PATCH' : 'PUT' });
  if (c.bb && i.state === 'closed' && v.state !== 'DECLINED')
    await assign(c, { path: path + '/decline', method: 'POST' });
  if (c.gh && i.ready !== undefined) {
    const name = i.ready ? 'markPullRequestReadyForReview' : 'convertPullRequestToDraft';
    const query = 'mutation($id:ID!){' + name + '(input:{pullRequestId:$id}){pullRequest{id}}}';
    const variables = { id: text(v.node_id) };
    const write = { path: '@graphql', method: 'POST', body: { query, variables } };
    const done = i.ready === !v.draft;
    if (!(await c.receipts.settle(write, () => (done ? 'done' : 'absent'), 'set')))
      await c.graph(query, variables);
  }
  const p = present(c, await rawPull(c, i.number));
  if (
    (i.state === 'closed' && p.state !== 'closed') ||
    (i.state === 'open' && !['open', 'draft'].includes(p.state)) ||
    (i.ready !== undefined && i.ready === (p.state === 'draft')) ||
    (i.body !== undefined && i.body !== p.body)
  )
    fail();
  savePull(c, p);
  return p;
}
export async function request(c: Client, n: number, handle: string) {
  const path = c.pulls + '/' + n;
  const v = await rawPull(c, n);
  if (c.gh)
    await assign(c, {
      path: path + '/requested_reviewers',
      method: 'POST',
      body: { reviewers: [handle] },
    });
  else {
    const selected = (
      await all(c, c.gl ? '/members/all?query=' + encodeURIComponent(handle) : '/default-reviewers')
    ).filter((x) => login(x) === handle || x.uuid === handle);
    const user = selected[0];
    if (!user || selected.length !== 1) fail('forge.not_found');
    const existing = rows(v.reviewers ?? []);
    const reviewers = [...existing, user];
    await assign(c, {
      path,
      method: 'PUT',
      body: c.gl
        ? { reviewer_ids: reviewers.map((r) => Number(id(r.id))) }
        : { reviewers: reviewers.map((r) => ({ uuid: id(r.uuid) })) },
    });
  }
  const p = present(c, await rawPull(c, n));
  if (!p.reviewers.some((r) => r.name === handle)) fail();
  savePull(c, p);
  return p;
}
