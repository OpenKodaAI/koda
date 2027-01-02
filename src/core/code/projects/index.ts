import { schedule } from './maintenance';
import { watchForgeDefault } from './retention';
import { KodaError } from '../../kernel';
import type { ProjectAccess, WorkingCopy } from '../ports';
import type { ProjectsDeps } from './ports';
import { projectAreas } from './areas';
import { grant } from './catalog';
import { cloneOnHost } from './clone-on-host';
import { createBranch } from './creation';
import { givenProjects, trustedCheckout } from './given';
import { removeMade } from './removal';
import { transfer } from './start';
export type { TrustedCheckout } from './given';
export type { PrivateFolder, ProjectPlace, ProjectsDeps } from './ports';

export function createProjects(d: ProjectsDeps) {
  const stop = new AbortController();
  const areas = projectAreas(d, stop.signal);
  const { local, byRepo, byTree, service } = areas;
  const stopDefaults = watchForgeDefault(d);
  let cancel: ReturnType<typeof schedule> | undefined;
  const trusted = d.db.conn.prepare<[], { id: string; path: string }>(
    "SELECT id,path FROM repos WHERE trust='trusted' AND host_id IS NULL ORDER BY id",
  );
  const sessionTarget = (id: string) => byTree(id).sessionTarget(id);
  const access: ProjectAccess & {
    scriptTarget(id: string): WorkingCopy;
    assertAccount(repoId: string, accountId: string): void;
    copyTarget(id: string): WorkingCopy;
    sessionTarget(id: string): WorkingCopy;
  } = {
    createCheckpoint: (id, input) => byTree(id).checkpoints.createCheckpoint(id, input),
    changedPaths: (id, from, to) => byTree(id).checkpoints.changedPaths(id, from, to),
    restoreCheckpoint: (id, ref, input) => byTree(id).checkpoints.restoreCheckpoint(id, ref, input),
    assertAccount(repoId, accountId) {
      const at = byRepo(repoId);
      const row = at.c.row(repoId);
      if (!at.c.trusted(row)) throw new KodaError('code.untrusted');
      if (transfer(at.d, row, 'fetch').accountId !== accountId)
        throw new KodaError('git.credential_host_mismatch');
    },
    copyTarget: (id) => byTree(id).c.resolve(id, 'copy'),
    resolve: (id) => byTree(id).c.resolve(id),
    primary: (id) => byRepo(id).c.primary(id),
    scriptTarget: (id) => byTree(id).c.resolve(id, true),
    sessionTarget,
    async authorizeSession(id, signal) {
      const { c, recognise } = byTree(id);
      await recognise.look(c.tree(id).repo_id, signal);
      const checkout = sessionTarget(id);
      const expected = grant(c.row(checkout.repoId));
      const review = await c.reviewed(checkout, signal);
      signal.throwIfAborted();
      const valid = () => {
        try {
          const current = sessionTarget(id);
          return (
            current.repoId === checkout.repoId &&
            current.root === checkout.root &&
            grant(c.row(current.repoId)) === expected
          );
        } catch {
          return false;
        }
      };
      if (!valid()) throw new KodaError('code.untrusted');
      return { ...checkout, valid, remoteHosts: review.remoteHosts ?? [] };
    },
    createBranch(id, name, start) {
      const at = byRepo(id);
      return at.c.projects.run(id, () => createBranch(at.d, at.c, id, name, start));
    },
    async forkCheckpoint(id, ref, signal) {
      const { repoId } = sessionTarget(id);
      return (
        await service.createWorktree(
          { repoId, from: { checkpoint: ref } },
          { principal: 'system', clientId: 'engine', signal },
        )
      ).value;
    },
    withWriter(id, write) {
      return local.c.writers.run(id, () => {
        sessionTarget(id);
        return write();
      });
    },
  };
  return {
    access,
    /** For the bundle of a run on a host with a Core (L24b §5.15). */
    trustedCheckout: (id: string) => trustedCheckout(byTree(id).d, byTree(id).c, id),
    /** On such a host: the checkout of a bundle. */
    given: givenProjects(local.d, local.c),
    /** The tools of an agent. A session has its project on the computer where it works. */
    gitTools: {
      ...local.gitTools,
      prepare: (action, scope, signal) =>
        areas.of(scope.hostId).gitTools.prepare(action, scope, signal),
      prepareForge(scope, signal, input) {
        const { prepareForge } = areas.of(scope.hostId).gitTools;
        if (!prepareForge) throw new KodaError('core.internal');
        return prepareForge(scope, signal, input);
      },
    } satisfies typeof local.gitTools,
    forgeSource: {
      resolve: (repoId: string, tree?: string) => byRepo(repoId).forgeSource.resolve(repoId, tree),
      verify: (id, signal) => byRepo(id).forgeSource.verify(id, signal),
      pushed: (id, signal) => byTree(id).forgeSource.pushed(id, signal),
    } satisfies typeof local.forgeSource,
    /** The head of a worktree while a window shows it (L22 §5.2). */
    heads: {
      hold: (id: string) => byTree(id).watch.hold(id),
      head: (id: string) => byTree(id).watch.head(id),
      onChanged: areas.onHeadChanged,
    },
    trustedProjects() {
      return trusted.all().filter(({ id }) => local.c.trusted(local.c.row(id)));
    },
    start() {
      if (!stop.signal.aborted)
        cancel ??= schedule(d, local.c, service, stop.signal, areas.connected);
    },
    service,
    /** "Delete everything" with the files of the workspace (L02 §5.11). */
    removeMade: () => removeMade(local.d, local.c),
    cloneOnHost: cloneOnHost(areas.of),
    async close() {
      stopDefaults();
      stop.abort();
      await cancel?.();
      for (const { recognise } of areas.all()) recognise.close();
      await Promise.all(areas.all().map(({ watch }) => watch.close()));
    },
  };
}
