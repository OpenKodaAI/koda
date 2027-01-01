import { PullRequestSchema, type PullRequestView } from '@koda/contracts/entities/forge';
import type { Attempt } from './attempts';
import type { Client } from './client';
import { attribution, savePull } from './cache';
import { all, recent, type Window } from './pages';
import { noteWindow, openWindow, refreshWindow } from './windows';
import { fail, id, num, oid, parse, row, rows, stamp, text, wrap, type Row } from './protocol';
import { suggested } from './target';
import { login, timeline } from './reviews';
import { checks } from './jobs';
import { pullSummary, recentComments } from './pull-summary';
import type { PullSource } from './ports';

export async function project(c: Client) {
  const repo = row(await c.get(''));
  if (
    c.gl &&
    repo.repository_object_format !== undefined &&
    c.t.format !== repo.repository_object_format
  )
    fail('forge.object_format_mismatch');
  const name = repo.full_name ?? repo.path_with_namespace;
  if (name && text(name).toLowerCase() !== c.t.path.toLowerCase()) fail('git.url_refused');
  return repo;
}
export function branches(c: Client, v: Row) {
  if (c.gl)
    return {
      headSha: oid(c.t, v.sha),
      sourceBranch: text(v.source_branch),
      targetBranch: text(v.target_branch),
    };
  const source = row(c.bb ? v.source : v.head),
    dest = row(c.bb ? v.destination : v.base);
  const target = c.bb ? dest.repository : dest.repo;
  if (
    target &&
    row(target).full_name &&
    text(row(target).full_name).toLowerCase() !== c.t.path.toLowerCase()
  )
    fail('git.url_refused');
  return {
    headSha: oid(c.t, c.bb ? row(source.commit).hash : source.sha),
    sourceBranch: text(c.bb ? row(source.branch).name : source.ref),
    targetBranch: text(c.bb ? row(dest.branch).name : dest.ref),
  };
}
/** False for a fork, including one deleted since: the provider then sends no source repository. */
export function sameRepository(c: Client, v: Row) {
  const source = c.gl ? v.source_project_id : c.gh ? row(v.head).repo : row(v.source).repository;
  if (source == null) return false;
  if (c.gl) return id(source) === id(v.target_project_id);
  if (c.gh) return text(row(source).full_name).toLowerCase() === c.t.path.toLowerCase();
  return id(row(source).uuid) === id(row(row(v.destination).repository).uuid);
}
export async function source(c: Client, n: number): Promise<PullSource> {
  const v = await rawPull(c, n);
  const { headSha, sourceBranch: branch } = branches(c, v);
  if (sameRepository(c, v)) return { headSha, branch, source: 'same-repo' };
  if (!c.bb) return { headSha, branch, source: 'fork' };
  const repo = row(row(v.source).repository);
  const name = text(repo.full_name);
  if (
    !/^[-\w.]+\/[-\w.]+$/.test(name) ||
    name.split('/')[0] !== c.t.path.split('/')[0] ||
    name.split('/').some((p) => p === '.' || p === '..')
  )
    fail('git.url_refused');
  const full =
    repo.links && row(repo.links).clone ? repo : row(await c.get('@/2.0/repositories/' + name));
  if (full.uuid !== repo.uuid || full.full_name !== name) fail('git.url_refused');
  const cloneUrl = rows(row(full.links).clone).find((link) => link.name === 'https')?.href;
  if (
    cloneUrl !== 'https://bitbucket.org/' + name + '.git' &&
    cloneUrl !== 'https://bitbucket.org/' + name
  )
    fail('git.url_refused');
  return { headSha, branch, source: 'fork', cloneUrl };
}
export function stateOf(v: Row) {
  switch (v.state) {
    case 'OPEN':
    case 'open':
    case 'opened':
      return v.draft ? 'draft' : 'open';
    case 'MERGED':
    case 'merged':
      return 'merged';
    case 'closed':
    case 'DECLINED':
    case 'SUPERSEDED':
      return v.merged_at || v.merged ? 'merged' : 'closed';
    default:
      return fail();
  }
}
function mergeable(v: Row) {
  const m = v.detailed_merge_status ?? v.mergeable_state;
  if (m === 'clean' || m === 'mergeable') return 'clean';
  if (m === 'dirty' || m === 'conflict') return 'conflicts';
  return ['blocked', 'behind', 'unstable', 'not_approved', 'ci_must_pass', 'draft_status'].includes(
    String(m),
  )
    ? 'blocked'
    : 'checking';
}
export function present(c: Client, v: Row) {
  const number = num(v.number ?? v.iid ?? v.id);
  const a = attribution(c, number);
  const reviewers = new Map<string, string>();
  for (const r of rows(v.requested_reviewers ?? v.reviewers ?? []))
    reviewers.set(login(r), 'pending');
  for (const r of rows(v.participants ?? []))
    if (r.role !== 'AUTHOR')
      reviewers.set(
        login(r.user),
        r.approved ? 'approved' : r.state === 'changes_requested' ? 'changes-requested' : 'pending',
      );
  const linked = c.d.linked?.(c.t.repoId, number);
  const refs = branches(c, v);
  const fixAgentId = suggested(c, number, refs.sourceBranch).agentId;
  return parse(PullRequestSchema, {
    repoId: c.t.repoId,
    number,
    title: text(v.title),
    body: wrap(v.body ?? v.description),
    state: stateOf(v),
    author: {
      name: login(v.user ?? v.author),
      ...(a?.agent_id ? { kind: 'agent', agentId: a.agent_id } : { kind: 'human' }),
    },
    ...refs,
    ...(sameRepository(c, v) ? {} : { fork: true }),
    ...(fixAgentId ? { fixAgentId } : {}),
    commentCount:
      c.gh && v.comments !== undefined && v.review_comments !== undefined
        ? num(v.comments) + num(v.review_comments)
        : v.user_notes_count === undefined
          ? null
          : num(v.user_notes_count),
    added: v.additions ?? null,
    removed: v.deletions ?? null,
    filesChanged: v.changed_files ?? null,
    commits: v.commits ?? null,
    labels: Array.isArray(v.labels)
      ? v.labels.map((x: unknown) => (typeof x === 'string' ? x : row(x).name))
      : [],
    reviewers: [...reviewers].map(([name, state]) => ({ name, state })),
    reviewDecision: [...reviewers.values()].includes('changes-requested')
      ? 'changes-requested'
      : 'review-required',
    mergeable: mergeable(v),
    checks: [],
    comments: [],
    createdAt: stamp(v.created_at ?? v.created_on),
    updatedAt: stamp(v.updated_at ?? v.updated_on),
    ...(linked ? { linked } : {}),
    ...(c.gl && typeof v.auto_merge === 'boolean' ? { autoMerge: v.auto_merge } : {}),
  });
}
export async function rawPull(c: Client, n: number) {
  if (c.gl) await project(c);
  const v = row(await c.get(c.pulls + '/' + n));
  if (num(v.number ?? v.iid ?? v.id) !== n) fail();
  return v;
}
type Listed = PullRequestView['state'] | 'all';
/** The provider's own state filter, then the order in which a bounded window stays useful. */
function query(c: Client, state: Listed, order: 'created' | 'updated') {
  const wanted = state === 'draft' ? 'open' : state;
  if (c.bb) {
    const states = {
      all: ['OPEN', 'MERGED', 'DECLINED', 'SUPERSEDED'],
      open: ['OPEN'],
      merged: ['MERGED'],
      closed: ['DECLINED', 'SUPERSEDED'],
    }[wanted];
    return '?' + states.map((v) => 'state=' + v + '&').join('') + 'sort=-' + order + '_on';
  }
  if (c.gl)
    return (
      '?state=' + (wanted === 'open' ? 'opened' : wanted) + '&order_by=' + order + '_at&sort=desc'
    );
  // GitHub reports a merged pull as closed.
  const known = wanted === 'merged' ? 'closed' : wanted;
  return '?state=' + known + '&sort=' + order + '&direction=desc';
}
/** Reads and caches the most recently updated pulls until `want` of them match `states`. */
async function read(c: Client, state: Listed, states: readonly string[] | null, want: number) {
  const matches = (v: string) => !states || states.includes(v);
  const { items, more } = await recent(
    c,
    c.pulls + query(c, state, 'updated'),
    (values) => values.filter((v) => matches(stateOf(v))).length >= want,
  );
  const saved = items.map((v) => savePull(c, present(c, v)));
  return { items: saved.filter((p) => matches(p.state)), more };
}
export async function pulls(
  c: Client,
  state: Listed,
  want = 100,
): Promise<Window<PullRequestView>> {
  if (c.gl) await project(c);
  const { items, more } = await read(c, state, state === 'all' ? null : [state], want);
  noteWindow(c, 'pull', state === 'open' || state === 'draft', more);
  return { items: items.map(pullSummary), more };
}
export async function refreshPulls(c: Client) {
  if (c.gl) await project(c);
  await refreshWindow(c, 'pull', (state) =>
    state === 'all' ? read(c, 'all', null, 1) : read(c, 'open', ['open', 'draft'], openWindow),
  );
}
/** Pulls in every state that can come from a create whose answer was lost, newest first. */
export async function created(c: Client, first: Attempt) {
  const recentEnough = (v: Row) => first.reaches(v.created_at ?? v.created_on);
  const { items } = await recent(
    c,
    c.pulls + query(c, 'all', 'created'),
    (values) => !values.every(recentEnough),
  );
  return items.filter(recentEnough);
}
export async function detail(c: Client, n: number) {
  return (await checkedPull(c, n)).pull;
}
export async function checkedPull(c: Client, n: number) {
  const v = await rawPull(c, n),
    p = present(c, v);
  const result = await timeline(c, n);
  p.commentCount = result.items.reduce((sum, item) => sum + 1 + (item.replies?.length ?? 0), 0);
  p.comments = recentComments(result.items);
  if (c.gh) {
    p.reviewDecision =
      result.decision === 'APPROVED'
        ? 'approved'
        : result.decision === 'CHANGES_REQUESTED'
          ? 'changes-requested'
          : 'review-required';
    p.autoMerge = result.auto;
  } else if (c.gl) {
    const approvals = row(await c.get(c.pulls + '/' + n + '/approvals'));
    if (approvals.approved === true) p.reviewDecision = 'approved';
    for (const r of rows(approvals.approved_by ?? []))
      p.reviewers.push({ name: login(r.user), state: 'approved' });
  } else {
    const list = await all(c, c.pulls + '/' + n + '/mergeability/checks');
    if (list.some((x) => x.blocking === true))
      p.mergeable = list.some((x) => x.blocking && /conflict/i.test(String(x.name)))
        ? 'conflicts'
        : 'blocked';
    else if (list.length && list.every((x) => x.blocking === false)) p.mergeable = 'clean';
    if (p.reviewDecision !== 'changes-requested' && p.reviewers.some((x) => x.state === 'approved'))
      p.reviewDecision = 'approved';
  }
  const jobs = await checks(c, v, p.headSha);
  p.checks = jobs.items;
  savePull(c, p, jobs);
  return { pull: p, pipelineId: jobs.pipelineId };
}
