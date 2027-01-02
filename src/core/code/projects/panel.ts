import { publishEvent } from '../../db';
import { KodaError } from '../../kernel';
import type { ProjectsDeps } from './ports';
import type { Catalog } from './catalog';
import type { ProjectService, WorkingCopy } from '../ports';
import { commands, contained, checked, paths } from './shared';
import { fetchRemote, resolveRef, transfer } from './start';
import { identity } from './profiles';
import { commitOnce, lookedUp } from './lost-reply';
import { checkPush } from './push-result';
import { history } from './status';
import { parseStatus } from './parse-status';
import { details } from './diff';
import type { Monitor } from './watch';
import type { ConnectionCaller } from '@koda/contracts/rpc/connection-service';

async function discard(d: ProjectsDeps, w: WorkingCopy, selected: string[], signal?: AbortSignal) {
  const run = commands(d, w.root, signal);
  const { changes } = await parseStatus(
    d.clock,
    (await run(['status', '--porcelain=v2', '--untracked-files=all', '-z'])).data,
    signal,
  );
  const tracked: string[] = [],
    untracked: string[] = [];
  for (const path of new Set(selected)) {
    const change = changes.find((v) => v.path === path && !v.staged);
    if (!change) throw new KodaError('git.path_not_changed');
    if (change.status === 'untracked') {
      const file = await contained(d, w.root, path);
      if ((await d.workspace.lstat(file))?.kind !== 'file') throw new KodaError('code.path_denied');
      untracked.push(file);
    } else tracked.push(path);
  }
  if (tracked.length)
    await run(
      ['restore', '--worktree', '--source=HEAD', '--pathspec-from-file=-', '--pathspec-file-nul'],
      paths(tracked),
    );
  for (const file of untracked) await d.workspace.moveToTrash(file, d.ids.next('run'));
}
function ensureLocal(c: Catalog, w: WorkingCopy) {
  if (c.tree(w.worktreeId).origin_pull_head === 'fork') throw new KodaError('git.pr_from_fork');
}
async function send(
  d: ProjectsDeps,
  c: Catalog,
  w: WorkingCopy,
  caller: ConnectionCaller,
  force = false,
) {
  ensureLocal(c, w);
  const r = c.row(w.repoId);
  const run = commands(d, w.root, caller.signal);
  const branch = (await run(['symbolic-ref', '--short', 'HEAD'])).text;
  d.git.validate(branch, 'branch');
  d.git.validate(r.remote_name, 'remote');
  if (force && branch === r.default_branch) throw new KodaError('git.protected_branch');
  const headSha = await resolveRef(d, w, 'HEAD', caller.signal);
  const lease = force
    ? [
        '--force-with-lease=refs/heads/' +
          branch +
          ':' +
          (await resolveRef(d, w, 'refs/remotes/' + r.remote_name + '/' + branch, caller.signal)),
      ]
    : [];
  const trustedHash = await c.authority(w, caller.signal);
  const options = { trustedHash, transfer: transfer(d, r, 'push'), timeoutMs: 120000 };
  d.db.writeDurable(() => {});
  const ref = 'refs/heads/' + branch;
  const push = async () =>
    checkPush(
      await run(
        [
          'push',
          '--porcelain',
          '--no-recurse-submodules',
          ...lease,
          '--set-upstream',
          '--end-of-options',
          r.remote_name,
          'HEAD:' + ref,
        ],
        { ...options, acceptExit: [0, 1] },
      ),
    );
  await lookedUp(
    d,
    caller.signal,
    async () => (await push(), true),
    async () => {
      const { text } = await run(
        ['ls-remote', '--refs', '--end-of-options', r.remote_name, ref],
        options,
      );
      return text === headSha + '\t' + ref || undefined;
    },
  );
  const changeSeq = d.db.write((tx) => {
    publishEvent(d, tx, 'branch.pushed', caller.principal, {
      repoId: r.id,
      worktreeId: c.tree(w.worktreeId).id,
      branch,
      headSha,
      createdByKoda: true,
    });
    return c.feed(tx, r.id, w.worktreeId);
  });
  d.forge.refresh(r.id);
  return { value: { ok: true as const, upstream: r.remote_name + '/' + branch }, changeSeq };
}
type Methods =
  | 'fetch'
  | 'diff'
  | 'log'
  | 'sourceControl'
  | 'stashList'
  | 'openInEditor'
  | 'stage'
  | 'unstage'
  | 'discard'
  | 'commit'
  | 'push'
  | 'stash'
  | 'stashPop';
export function panel(d: ProjectsDeps, c: Catalog, watch: Monitor): Pick<ProjectService, Methods> {
  function write<T>(id: string, task: (w: WorkingCopy) => Promise<T>) {
    return c.writers.run(id, () => c.index.run(id, () => task(c.checkout(id))));
  }
  function mutate(
    id: string,
    caller: ConnectionCaller,
    task: (w: WorkingCopy) => Promise<unknown>,
  ) {
    return write(id, async (w) => {
      d.db.writeDurable(() => {});
      await task(w);
      return watch.refresh(id, caller.signal, true);
    });
  }
  return {
    ...details(d, c),
    async sourceControl({ worktreeId }, { signal }) {
      return (await watch.refresh(worktreeId, signal)).value;
    },
    log({ worktreeId, limit = 50, cursor }, { signal }) {
      return history(d, c.checkout(worktreeId), signal, limit, cursor);
    },
    fetch({ repoId }, { signal = new AbortController().signal }) {
      return c.projects.run(repoId, async () => ({
        value: { ok: true as const },
        changeSeq: await fetchRemote(d, c, c.mainCheckout(repoId), signal),
      }));
    },
    stage({ worktreeId, paths: files }, caller) {
      return mutate(worktreeId, caller, async (w) => {
        files.forEach((v) => checked(d, w.root, v));
        await commands(
          d,
          w.root,
          caller.signal,
        )(['add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], paths(files));
      });
    },
    unstage({ worktreeId, paths: files }, caller) {
      return mutate(worktreeId, caller, async (w) => {
        files.forEach((v) => checked(d, w.root, v));
        await commands(
          d,
          w.root,
          caller.signal,
        )(['reset', '--quiet', '--pathspec-from-file=-', '--pathspec-file-nul'], paths(files));
      });
    },
    discard({ worktreeId, paths: files }, caller) {
      return mutate(worktreeId, caller, (w) => discard(d, w, files, caller.signal));
    },
    commit({ worktreeId, message, amend, push }, caller) {
      return write(worktreeId, async (w) => {
        if (!message.trim() || message.includes('\0')) throw new KodaError('git.empty_message');
        if (push) ensureLocal(c, w);
        const run = commands(d, w.root, caller.signal);
        const r = c.row(w.repoId);
        const trustedHash = await c.authority(w, caller.signal);
        const profile = identity(d, r.git_profile_id, r.forge);
        const branch =
          (await run(['symbolic-ref', '--short', '--quiet', 'HEAD'], { acceptExit: [0, 1] }))
            .text || 'HEAD';
        if (
          !amend &&
          !(
            await run(['diff', '--no-ext-diff', '--no-textconv', '--cached', '--quiet', '--'], {
              acceptExit: [0, 1],
            })
          ).exitCode
        )
          throw new KodaError('git.nothing_staged');
        if (!profile)
          for (const key of ['user.name', 'user.email'])
            if (!(await run(['config', '--get', key], { acceptExit: [0, 1] })).text)
              throw new KodaError('git.identity_missing');
        const options = {
          trustedHash,
          runHooks: true,
          ...(profile ? { identity: profile } : {}),
          stdin: Buffer.from(message),
        };
        d.db.writeDurable(() => {});
        await commitOnce(d, w, { message, amend: !!amend, signal: caller.signal }, () =>
          run(['commit', ...(amend ? ['--amend'] : []), '-F', '-'], options),
        );
        const sha = await resolveRef(d, w, 'HEAD', caller.signal);
        d.db.write((tx) => {
          publishEvent(d, tx, 'commit.created', caller.principal, {
            repoId: r.id,
            worktreeId: c.tree(worktreeId).id,
            branch,
            headSha: sha,
            createdByKoda: true,
          });
          c.feed(tx, r.id, worktreeId);
        });
        if (push) await send(d, c, w, caller);
        const { value: state, changeSeq } = await watch.refresh(worktreeId, caller.signal);
        return { value: { sha, state }, changeSeq };
      });
    },
    push({ worktreeId, forceWithLease }, caller) {
      return write(worktreeId, (w) => send(d, c, w, caller, forceWithLease));
    },
    stash({ worktreeId, message }, caller) {
      return mutate(worktreeId, caller, async (w) => {
        const trustedHash = await c.authority(w, caller.signal);
        const r = c.row(w.repoId),
          profile = identity(d, r.git_profile_id, r.forge);
        await commands(
          d,
          w.root,
          caller.signal,
        )(['stash', 'push', '--include-untracked', ...(message ? ['-m', message] : [])], {
          trustedHash,
          ...(profile ? { identity: profile } : {}),
        });
      });
    },
    stashPop({ worktreeId, index }, caller) {
      return mutate(worktreeId, caller, async (w) => {
        const trustedHash = await c.authority(w, caller.signal);
        const run = commands(d, w.root, caller.signal);
        if (
          (
            await run(['rev-parse', '--verify', '--quiet', 'stash@{' + index + '}'], {
              acceptExit: [0, 1, 128],
            })
          ).exitCode
        )
          throw new KodaError('git.stash_not_found');
        const result = await run(['stash', 'pop', '--index', 'stash@{' + index + '}'], {
          trustedHash,
          acceptExit: [0, 1],
        });
        if (result.exitCode) throw new KodaError('git.stash_conflict');
      });
    },
  };
}
