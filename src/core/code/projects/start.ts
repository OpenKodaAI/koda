import { KodaError, isKodaError } from '../../kernel';
import type { ProjectsDeps } from './ports';
import type { ProjectService, WorkingCopy } from '../ports';
import type { Catalog, Repo } from './catalog';
import { commands } from './shared';
import { identity } from './profiles';
import { remoteInfo, slug } from './discovery';
import { checkpointRef } from './checkpoints';
type Create = Parameters<ProjectService['createWorktree']>[0];
/** The remote did not answer or refused the sign-in. The local ref can still start a worktree. */
const UNREAD = ['git.network', 'git.auth_failed', 'git.ssh_auth_failed'];

export function transfer(
  d: ProjectsDeps,
  r: Repo,
  direction: 'fetch' | 'push',
  remote = r.remote_name,
) {
  const picker = identity(d, r.git_profile_id, r.forge);
  const accountId = picker?.accountId ?? d.forge.status(r.id).account?.id;
  return { repoId: r.id, remote, direction, ...(accountId ? { accountId } : {}) };
}
export async function fetchRemote(
  d: ProjectsDeps,
  c: Catalog,
  w: WorkingCopy,
  signal: AbortSignal,
  ref?: string,
  url?: string,
) {
  const r = c.row(w.repoId);
  if (ref) d.git.validate(ref, 'ref');
  const remote = url ?? r.remote_name;
  d.git.validate(remote, url ? 'url' : 'remote');
  const trustedHash = r.trust === 'trusted' ? await c.authority(w, signal) : undefined;
  const options = trustedHash
    ? { trustedHash, transfer: transfer(d, r, 'fetch', remote) }
    : { transfer: { repoId: r.id, remote, direction: 'fetch' as const } };
  await commands(
    d,
    w.root,
    signal,
  )(['fetch', '--no-recurse-submodules', '--end-of-options', remote, ...(ref ? [ref] : [])], {
    ...options,
    timeoutMs: ref ? 60000 : 120000,
  });
  return d.db.write((tx) => {
    tx.conn.prepare('update repos set last_fetch_at=? where id=?').run(d.clock.now(), r.id);
    return c.feed(tx, r.id, w.worktreeId);
  });
}
export async function resolveRef(
  d: ProjectsDeps,
  w: WorkingCopy,
  ref: string,
  signal?: AbortSignal,
) {
  d.git.validate(ref, 'ref');
  const result = await commands(
    d,
    w.root,
    signal,
  )(['rev-parse', '--verify', '--quiet', '--end-of-options', ref + '^{commit}'], {
    acceptExit: [0, 1, 128],
  });
  if (result.exitCode) throw new KodaError('git.ref_not_found');
  return d.git.oid(result.text, w.format);
}
export async function base(
  d: ProjectsDeps,
  c: Catalog,
  w: WorkingCopy,
  input: Create,
  signal: AbortSignal,
) {
  const { from } = input;
  const r = c.row(input.repoId);
  const run = commands(d, w.root, signal);
  if ('missing' in from) {
    const prior = c.tree(from.missing);
    if (prior.repo_id !== input.repoId) throw new KodaError('code.worktree_not_found');
    if (prior.is_primary) throw new KodaError('worktree.primary');
    if (prior.state !== 'missing') throw new KodaError('worktree.name_taken');
    if (c.busy(prior.id)) throw new KodaError('worktree.sessions_running');
    if (prior.branch === 'HEAD') throw new KodaError('git.ref_not_found');
    d.git.validate(prior.branch, 'branch');
    const sha = await resolveRef(d, w, 'refs/heads/' + prior.branch, signal);
    return {
      name: prior.name,
      branch: prior.branch,
      sha,
      source: prior.origin_pull_head ?? undefined,
      offline: false,
    };
  }
  const prefix = String(d.settings.get('git.branchPrefix') ?? 'koda/');
  if ('ref' in from) d.git.validate(from.ref, 'ref');
  if ('checkpoint' in from && !checkpointRef.test(from.checkpoint))
    throw new KodaError('git.invalid_ref');
  async function pull(number: number) {
    const head = await d.forge.pullSource(r.id, number, signal);
    d.git.validate(head.branch, 'branch');
    const source = head.source;
    const expected =
      r.forge === 'bitbucket' && /^[a-f0-9]{12,39}$/.test(head.headSha)
        ? head.headSha
        : d.git.oid(head.headSha, w.format);
    if (head.cloneUrl) {
      d.git.validate(head.cloneUrl, 'url');
      if (
        !r.forge_base_url ||
        !head.cloneUrl.startsWith('https://') ||
        remoteInfo(d, head.cloneUrl)?.base !== r.forge_base_url
      )
        throw new KodaError('git.url_refused');
    }
    const ref = head.cloneUrl
      ? 'refs/heads/' + head.branch
      : source === 'same-repo'
        ? head.branch
        : r.forge === 'gitlab'
          ? 'refs/merge-requests/' + number + '/head'
          : 'refs/pull/' + number + '/head';
    await fetchRemote(d, c, w, signal, ref, head.cloneUrl);
    const sha = await resolveRef(d, w, 'FETCH_HEAD', signal);
    if (!sha.startsWith(expected)) throw new KodaError('forge.pr_head_mismatch');
    const name = 'pr-' + number;
    const existing = await run(['show-ref', '--verify', '--quiet', 'refs/heads/' + head.branch], {
      acceptExit: [0, 1],
    });
    const branch = source === 'same-repo' && existing.exitCode ? head.branch : prefix + name;

    return { name, branch, source, sha, offline: false };
  }
  async function ordinary(from: Exclude<Create['from'], { pull: number } | { missing: string }>) {
    let offline = false;
    let name: string;
    if ('issue' in from) {
      const title = slug(await d.forge.issueTitle(r.id, from.issue, signal));
      name = from.issue + (title ? '-' + title : '');
    } else if ('checkpoint' in from) name = 'fork-' + d.ids.ulid().toLowerCase();
    else name = input.name || slug(from.ref) || d.ids.ulid().toLowerCase();
    const branch = prefix + name;
    let ref = 'checkpoint' in from ? from.checkpoint : 'ref' in from ? from.ref : r.default_branch;
    if (
      !('checkpoint' in from) &&
      !(
        await run(['remote', 'get-url', '--end-of-options', r.remote_name], {
          acceptExit: [0, 2, 128],
        })
      ).exitCode
    ) {
      try {
        await fetchRemote(d, c, w, signal, ref);
        ref = 'FETCH_HEAD';
      } catch (e) {
        if (!isKodaError(e)) throw e;
        offline = UNREAD.includes(e.code);
        if (!offline && e.code !== 'git.ref_not_found') throw e;
      }
    }
    const sha = await resolveRef(d, w, ref, signal);

    return { name, branch, source: undefined, sha, offline };
  }
  const target = 'pull' in from ? await pull(from.pull) : await ordinary(from);
  d.git.validate(target.branch, 'branch');
  return { ...target, name: input.name ?? target.name };
}
