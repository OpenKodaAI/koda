import { idSchema } from '@koda/contracts/schemas/ids';
import { KodaError } from '../../kernel';
import { publishEvent } from '../../db';
import { WorktreeNameSchema } from '@koda/contracts/entities/code';
import type { ProjectService } from '../ports';
import type { ProjectsDeps } from './ports';
import type { Catalog } from './catalog';
import { commands, pathsOf, placeOf } from './shared';
import { reserveCheckout } from './reservation';
import { script, share, transition } from './scripts';
import { base, resolveRef } from './start';
import { slug } from './discovery';

export function creation(
  d: ProjectsDeps,
  c: Catalog,
): Pick<ProjectService, 'createWorktree' | 'runWorktreeScript'> {
  return {
    createWorktree(input, { principal, signal = new AbortController().signal }) {
      const { repoId, from, agentId } = input;
      const { join } = pathsOf(d);
      return c.projects.run(repoId, async () => {
        const r = c.row(repoId),
          main = c.mainCheckout(repoId);
        if (!c.trusted(r)) throw new KodaError('code.untrusted');
        const plan = await base(d, c, main, input, signal);
        const { name, branch, sha, offline } = plan;
        const restore = 'missing' in from;
        if (!WorktreeNameSchema.safeParse(name).success) throw new KodaError('git.invalid_ref');
        const parentOf = () =>
          join(
            // The setting names a folder of this computer.
            d.hostId === undefined
              ? String(d.settings.get('git.worktreePath') ?? d.worktreePath)
              : d.worktreePath,
            slug(r.name) || repoId,
          );
        const wanted = parentOf();
        const parent = await placeOf(d, wanted);
        const path = await placeOf(d, join(parent, name));
        if (!d.allowed(path)) throw new KodaError('code.path_denied');
        if (await d.workspace.lstat(path)) throw new KodaError('worktree.name_taken');
        const id = reserveCheckout(d, c, r, input, plan, path);
        try {
          await d.createParent(parent, () => {
            signal.throwIfAborted();
            const pending = c.tree(id);
            if (
              pending.state !== 'creating' ||
              pending.path !== path ||
              pending.repo_id !== repoId ||
              parentOf() !== wanted ||
              !c.trusted(c.row(repoId))
            )
              throw new KodaError('code.path_denied');
          });
          if ((await d.workspace.realpath(parent)) !== parent)
            throw new KodaError('code.path_denied');
          const trustedHash = await c.authority(main, signal);
          const run = commands(d, main.root, signal);
          if (restore) {
            // Git may still have a registration for the missing checkout. Keep locks and never force an occupied branch.
            await run(['worktree', 'prune'], { trustedHash });
            if (await d.workspace.lstat(path)) throw new KodaError('worktree.name_taken');
            if ((await resolveRef(d, main, 'refs/heads/' + branch, signal)) !== sha)
              throw new KodaError('git.ref_not_found');
            if (c.busy(id)) throw new KodaError('worktree.sessions_running');
          }
          if (parentOf() !== wanted || !c.trusted(c.row(repoId)))
            throw new KodaError('code.path_denied');
          await run(
            restore
              ? ['worktree', 'add', '--end-of-options', path, branch]
              : ['worktree', 'add', '-b', branch, '--end-of-options', path, sha],
            {
              trustedHash,
              timeoutMs: 60000,
            },
          );
          transition(d, c, id, 'copying');
          const w = { ...main, root: path, worktreeId: id };
          const warnings: Array<'copy_limit' | 'offline'> = offline ? ['offline'] : [];
          if (await share(d, w, signal)) warnings.push('copy_limit');
          await script(d, c, w, 'setup', signal);
          if (c.tree(id).state === 'copying')
            transition(d, c, id, 'ready', r.setup_script_hash_ok ? 'skipped' : 'none');
          return d.db.write((tx) => {
            publishEvent(d, tx, 'worktree.created', principal, { repoId: r.id, worktreeId: id });
            if (!restore)
              publishEvent(d, tx, 'git.branch_created', principal, {
                repoId: r.id,
                worktreeId: id,
                createdByKoda: true,
                agentId: agentId ? idSchema('agt').parse(agentId) : undefined,
                branch,
                headSha: sha,
                dedupKey: repoId + ':branch:' + id,
              });
            return {
              value: { ...c.treeView(c.tree(id)), ...(warnings.length ? { warnings } : {}) },
              changeSeq: c.feed(tx, repoId, id),
            };
          });
        } catch (e) {
          transition(d, c, id, restore ? 'missing' : 'failed');
          throw e;
        }
      });
    },
    async runWorktreeScript({ worktreeId, kind }, { signal = new AbortController().signal }) {
      return c.writers.run(worktreeId, async () => {
        const w = c.checkout(worktreeId);
        d.db.writeDurable(() => {});
        const terminalId = await script(d, c, w, kind, signal, true);
        if (!terminalId) throw new KodaError('code.script_not_approved');
        return {
          value: { terminalId: idSchema('trm').parse(terminalId) },
          changeSeq: d.feed.head(),
        };
      });
    },
  };
}
export async function createBranch(
  d: ProjectsDeps,
  c: Catalog,
  repoId: string,
  branch: string,
  start: string,
) {
  d.git.validate(branch, 'branch');
  const main = c.mainCheckout(repoId);
  const sha = await resolveRef(d, main, start);
  const trustedHash = await c.authority(main);
  await commands(d, main.root)(['branch', '--', branch, sha], { trustedHash });
  d.db.write((tx) => {
    publishEvent(d, tx, 'git.branch_created', 'system', {
      repoId: c.row(repoId).id,
      branch,
      headSha: sha,
      createdByKoda: true,
      dedupKey: repoId + ':branch:' + branch + ':' + sha,
    });
    c.feed(tx, repoId);
  });
}
