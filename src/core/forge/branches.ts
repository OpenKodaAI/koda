import type { KodaInputs } from '@koda/contracts/rpc';
import { validateRef } from '../code';
import type { Client } from './client';
import { fail, id, oid, row, text, type Row } from './protocol';
import { branches, project, rawPull, sameRepository, stateOf } from './pulls';

type DeleteBranch = KodaInputs['code']['deleteMergedBranch'];

function sameProject(c: Client, config: Row, v: Row) {
  if (!sameRepository(c, v)) return false;
  if (c.gl) return id(config.id) === id(v.target_project_id);
  if (c.bb) return id(config.uuid) === id(row(row(v.destination).repository).uuid);
  const key = id(config.id);
  return key === id(row(row(v.head).repo).id) && key === id(row(row(v.base).repo).id);
}
export function removable(c: Client, config: Row, v: Row) {
  const { sourceBranch, targetBranch } = branches(c, v);
  validateRef(sourceBranch);
  const base = text(c.bb ? row(config.mainbranch).name : config.default_branch);
  return sourceBranch !== targetBranch && sourceBranch !== base && sameProject(c, config, v);
}
async function githubRef(c: Client, branch: string, sha: string) {
  const details = row(await c.get('/branches/' + encodeURIComponent(branch)));
  if (details.protected !== false) fail('forge.action_unsupported');
  if (details.name !== branch || oid(c.t, row(details.commit).sha) !== sha)
    fail('forge.head_changed');
  const ref = branch
    .split('/')
    .map((s) => encodeURIComponent(s))
    .join('/');
  const latest = row(await c.get('/git/ref/heads/' + ref));
  const obj = row(latest.object);
  if (latest.ref !== 'refs/heads/' + branch || obj.type !== 'commit' || oid(c.t, obj.sha) !== sha)
    fail('forge.head_changed');
  return '/git/refs/heads/' + ref;
}
async function branchRef(c: Client, branch: string, sha: string) {
  if (c.gh) return githubRef(c, branch, sha);
  const path = (c.gl ? '/repository/branches/' : '/refs/branches/') + encodeURIComponent(branch);
  const current = row(await c.get(path));
  if (c.gl && (current.protected !== false || current.default !== false))
    fail('forge.action_unsupported');
  const head = c.gl ? row(current.commit).id : row(current.target).hash;
  if (current.name !== branch || oid(c.t, head) !== sha) fail('forge.head_changed');
  return path;
}
export async function removeMerged(c: Client, v: Row, branch: string, sha: string) {
  if (stateOf(v) !== 'merged') fail('forge.not_mergeable');
  const source = branches(c, v);
  if (source.headSha !== sha || source.sourceBranch !== branch) fail('forge.head_changed');
  if (!removable(c, await project(c), v)) fail('forge.action_unsupported');
  const path = await branchRef(c, branch, sha);
  // The exact branch is still there, so an earlier DELETE whose answer was lost did not happen.
  await c.receipts.settle({ path, method: 'DELETE' }, () => 'absent');
  // Only the documented 204 completes this receipt.
  if ((await c.request(path, { method: 'DELETE' })).status !== 204) fail();
}
export async function deleteMergedBranch(c: Client, i: DeleteBranch) {
  const raw = await rawPull(c, i.number);
  await removeMerged(c, raw, i.expectedSourceBranch, i.expectedHeadSha);
}
