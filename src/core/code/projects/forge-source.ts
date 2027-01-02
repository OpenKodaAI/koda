import { KodaError } from '../../kernel';
import type { WorkingCopy } from '../ports';
import type { Catalog } from './catalog';
import type { ProjectsDeps } from './ports';
import { identity } from './profiles';
import { commands } from './shared';
import { remoteInfo } from './discovery';
import { resolveRef, transfer } from './start';
import { branchOf } from './agent-local';
import { remoteTip } from './agent-remote';

export function forgeSource(d: ProjectsDeps, c: Catalog) {
  function resolve(repoId: string, tree?: string) {
    const r = c.row(repoId);
    if (r.forge === 'local' || !r.forge_base_url || !c.trusted(r)) return null;
    if (tree && c.resolve(tree).repoId !== repoId) throw new KodaError('code.worktree_not_found');
    const base = URL.parse(r.forge_base_url);
    if (base?.protocol !== 'https:' || base.origin !== r.forge_base_url) return null;
    const accountId = identity(d, r.git_profile_id, r.forge)?.accountId;
    return {
      repoId,
      provider: r.forge,
      host: base.host,
      path: r.owner + '/' + r.name,
      format: r.object_format,
      ...(accountId ? { accountId } : {}),
    };
  }
  async function reviewed(w: WorkingCopy, signal: AbortSignal) {
    const { gitConfigHash } = await c.reviewed(w, signal);
    const r = c.row(w.repoId);
    const run = commands(d, w.root, signal);
    d.git.validate(r.remote_name, 'remote');
    const url = await run(['remote', 'get-url', '--end-of-options', r.remote_name], {
      trustedHash: gitConfigHash,
    });
    const info = remoteInfo(d, url.text);
    const current = c.row(w.repoId);
    if (!c.trusted(current) || current.git_config_hash !== gitConfigHash)
      throw new KodaError('code.untrusted');
    if (
      !info ||
      current.remote_name !== r.remote_name ||
      info.project !== current.owner + '/' + current.name ||
      info.forge !== current.forge ||
      info.base !== current.forge_base_url ||
      current.object_format !== w.format
    )
      throw new KodaError('code.git_config_changed');
    return { run, trustedHash: gitConfigHash, r: current };
  }
  async function pushed(worktreeId: string, signal: AbortSignal) {
    const w = c.checkout(worktreeId);
    const { r, run, trustedHash } = await reviewed(w, signal);
    const branch = await branchOf({ d, run });
    if (branch === 'HEAD') throw new KodaError('git.not_pushed');
    const head = () => resolveRef(d, w, 'HEAD', signal);
    const headSha = await head();
    const ref = 'refs/heads/' + branch;
    const { data } = await run(['ls-remote', '--refs', '--end-of-options', r.remote_name, ref], {
      transfer: transfer(d, r, 'fetch'),
      trustedHash,
    });
    if (remoteTip({ d, w }, data, ref, 'git.not_pushed') !== headSha)
      throw new KodaError('git.not_pushed');
    const fresh = await reviewed(w, signal);
    if (
      fresh.trustedHash !== trustedHash ||
      fresh.r.remote_name !== r.remote_name ||
      c.resolve(worktreeId).root !== w.root ||
      (await branchOf({ d, run })) !== branch ||
      (await head()) !== headSha
    )
      throw new KodaError('git.not_pushed');
    return { branch, headSha };
  }
  return {
    resolve,
    async verify(id: string, signal: AbortSignal) {
      await reviewed(c.mainCheckout(id), signal);
    },
    pushed,
  };
}
