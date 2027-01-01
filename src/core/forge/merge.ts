import type { KodaInputs } from '@koda/contracts/rpc';
import { cachedPull, savePull, attribution } from './cache';
import type { Client } from './client';
import { fail, row, text, wait, type Row } from './protocol';
import type { Write } from './receipts';
import { removable, removeMerged } from './branches';
import { rawPull, project, present } from './pulls';

type Merge = KodaInputs['code']['merge'];
type Auto = KodaInputs['code']['setAutoMerge'];
function methodAllowed(c: Client, project: Row, v: Row, method: Merge['method']) {
  if (c.gh)
    return (
      project['allow_' + (method === 'merge' ? 'merge' : method) + '_merge'] === true ||
      (method === 'merge' && project.allow_merge_commit === true)
    );
  if (c.gl)
    return (
      method !== 'rebase' &&
      project.merge_method === 'merge' &&
      (method === 'squash' ? project.squash_option !== 'never' : project.squash_option !== 'always')
    );
  const branch = row(row(v.destination).branch);
  const allowed = branch.merge_strategies ?? project.merge_strategies;
  return Array.isArray(allowed) && allowed.includes(strategy(method));
}
function strategy(m: Merge['method']) {
  return m === 'merge' ? 'merge_commit' : m === 'rebase' ? 'rebase_merge' : 'squash';
}
async function queued(c: Client, path: string, body: unknown, location?: string) {
  const link = location ?? text(row(row(row(body).links).self).href);
  if (!URL.canParse(link, c.root.origin)) fail('integrations.host_not_allowed');
  const u = new URL(link, c.root.origin);
  if (
    u.origin !== c.root.origin ||
    u.username ||
    u.password ||
    u.search ||
    u.hash ||
    !u.pathname.startsWith(c.root.base + path + '/task-status/') ||
    !/^(?:[-\w]+|%7[Bb][-\w]+%7[Dd])$/.test(
      u.pathname.slice((c.root.base + path + '/task-status/').length),
    )
  )
    fail('integrations.host_not_allowed');
  for (let i = 0; i < 15; i++) {
    if (i) await wait(c.d.clock, 2000, c.signal);
    const r = await c.request(u.pathname.slice(c.root.base.length));
    const status = row(r.data).task_status ?? row(r.data).status;
    if (status === 'SUCCESS' || status === 'MERGED') return;
    if (status === 'FAILED' || status === 'ERROR') fail('forge.not_mergeable');
  }
  fail();
}
function request(c: Client, n: number, i: Pick<Merge, 'method'>, sha: string, remove: boolean) {
  const { method } = i;
  if (c.bb) {
    const body = { merge_strategy: strategy(method), close_source_branch: remove };
    return { path: c.pulls + '/' + n + '/merge', method: 'POST', body };
  }
  const body = c.gh
    ? { sha, merge_method: method }
    : { sha, squash: method === 'squash', should_remove_source_branch: remove };
  return { path: c.pulls + '/' + n + '/merge', method: 'PUT', body };
}
/** An earlier merge of this head whose answer was lost, whatever its method (L20 §5.8, R4070). */
function settle(c: Client, n: number, sha: string, state: string) {
  const earlier = (['squash', 'merge', 'rebase'] as const).flatMap((method) =>
    [false, true].map((remove) => request(c, n, { method }, sha, remove)),
  );
  return c.receipts.settle(earlier, () => (state === 'merged' ? 'done' : 'absent'));
}
async function confirm(c: Client, n: number, sha: string, branch: string, remove: boolean) {
  const merged = await rawPull(c, n);
  const confirmed = present(c, merged);
  if (confirmed.state !== 'merged' || confirmed.headSha !== sha) fail();
  savePull(c, confirmed);
  if (c.gh && remove) await removeMerged(c, merged, branch, sha);
  return confirmed;
}
export async function merge(c: Client, input: Merge) {
  const { number: n, expectedHeadSha: sha, method } = input;
  const v = await rawPull(c, n),
    p = present(c, v);
  if (p.headSha !== sha) fail('forge.head_changed');
  const deletes = input.deleteBranch ?? !!attribution(c, n);
  if (await settle(c, n, sha, p.state))
    return confirm(c, n, sha, p.sourceBranch, deletes && removable(c, await project(c), v));
  if (p.state !== 'open') fail('forge.not_mergeable');
  if (c.bb && !input.acceptNonAtomicHead) fail('forge.head_changed');
  const config = await project(c);
  if (c.bb && !row(row(v.destination).branch).merge_strategies) {
    const target = row(await c.get('/refs/branches/' + encodeURIComponent(p.targetBranch)));
    if (target.name !== p.targetBranch) fail('forge.method_not_allowed');
    config.merge_strategies = target.merge_strategies;
  }
  if (!methodAllowed(c, config, v, method)) fail('forge.method_not_allowed');
  const remove = deletes && removable(c, config, v);
  const { path, ...call } = request(c, n, input, sha, remove);
  if (c.bb) {
    const next = await rawPull(c, n);
    const latest = present(c, next);
    if (
      latest.headSha !== sha ||
      latest.state !== 'open' ||
      latest.targetBranch !== p.targetBranch ||
      latest.sourceBranch !== p.sourceBranch ||
      (remove && !removable(c, config, next))
    )
      fail('forge.head_changed');
    const result = await c.request(path, call);
    if (result.status === 202) await queued(c, path, result.data, result.location);
  } else {
    const result = row(await c.get(path, call));
    if (c.gh && result.merged !== true) fail('forge.not_mergeable');
  }
  return confirm(c, n, sha, p.sourceBranch, remove);
}
function autoRequest(c: Client, i: Auto, node: unknown, sha: string) {
  if (!c.gh) {
    const path = c.pulls + '/' + i.number;
    if (!i.enabled) return { path: path + '/cancel_merge_when_pipeline_succeeds', method: 'POST' };
    const body = { sha, auto_merge: true, squash: i.method === 'squash' };
    return { path: path + '/merge', method: 'PUT', body };
  }
  const verb = i.enabled ? 'enable' : 'disable';
  const query =
    'mutation($input:' +
    (i.enabled ? 'Enable' : 'Disable') +
    'PullRequestAutoMergeInput!){' +
    verb +
    'PullRequestAutoMerge(input:$input){pullRequest{autoMergeRequest{enabledAt}}}}';
  const input = {
    pullRequestId: text(node),
    ...(i.enabled ? { expectedHeadOid: sha, mergeMethod: i.method.toUpperCase() } : {}),
  };
  return { path: '@graphql', method: 'POST', body: { query, variables: { input } } };
}
export async function auto(c: Client, i: Auto) {
  if (c.bb) fail('forge.auto_merge_unavailable');
  const prev = cachedPull(c, i.number) ?? fail('forge.head_changed');
  const v = await rawPull(c, i.number);
  const p = present(c, v);
  if (p.headSha !== prev.headSha) fail('forge.head_changed');
  const config = await project(c);
  if (i.enabled && !methodAllowed(c, config, v, i.method)) fail('forge.method_not_allowed');
  if (c.gh && i.enabled && config.allow_auto_merge !== true) fail('forge.auto_merge_disabled');
  const write = autoRequest(c, i, v.node_id, p.headSha);
  const active = !!(v.auto_merge ?? v.merge_when_pipeline_succeeds);
  const repeated = await c.receipts.settle(
    write,
    () => (active === i.enabled ? 'done' : 'absent'),
    'set',
  );
  if (!repeated) await setAuto(c, i.enabled, write);
  const actual = await rawPull(c, i.number);
  const result = present(c, actual);
  if (c.gl && (result.autoMerge ?? !!actual.merge_when_pipeline_succeeds) !== i.enabled) fail();
  result.autoMerge = i.enabled;
  savePull(c, result);
  return result;
}
async function setAuto(c: Client, enabled: boolean, { path, ...call }: Write) {
  const data = await c.get(path, call);
  if (!c.gh) return;
  const answer = row(data);
  if (answer.errors) fail();
  const verb = enabled ? 'enable' : 'disable';
  const pull = row(row(row(answer.data)[verb + 'PullRequestAutoMerge']).pullRequest);
  if (!!pull.autoMergeRequest !== enabled) fail();
}
