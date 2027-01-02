import type { ProjectService } from '../ports';
import { agentGitTools } from './agent-tools';
import { catalog, projectLocks, type Catalog } from './catalog';
import { checkpoints } from './checkpoints';
import { creation } from './creation';
import { forgeSource } from './forge-source';
import { hostMembership, verifiedGit } from './host-membership';
import { notes } from './notes';
import { panel } from './panel';
import type { ProjectsDeps } from './ports';
import { profiles } from './profiles';
import { recognition } from './recognise';
import { registry } from './registry';
import { removal } from './removal';
import { KodaError } from '../../kernel';
import { monitor } from './watch';

/**
 * The same services for the projects of each computer (L20 §5.1). The rows, the locks and the forge
 * are the same for all. What differs is where Git runs, whose files are read and which folder is
 * trusted, and that is chosen here once: by the computer of the project that a call names.
 */

function areaOf(d: ProjectsDeps, c: Catalog, stop: AbortSignal, listeners: Set<() => void>) {
  const recognise = recognition(d, c, (id) => watch.renewed(id));
  const watch = monitor(d, c, stop, listeners, recognise.look);
  function sessionTarget(id: string) {
    const w = c.resolve(id);
    if (!c.trusted(c.row(w.repoId))) throw new KodaError('code.untrusted');
    return w;
  }
  function gitTarget(id: string) {
    sessionTarget(id);
    return c.checkout(id);
  }
  const service: ProjectService = {
    ...registry(d, c, watch.forget, recognise),
    ...profiles(d),
    ...notes(d, c),
    ...creation(d, c),
    removeWorktree: removal(d, c, watch.forget),
    ...panel(d, c, watch),
  };
  return {
    d,
    c,
    watch,
    recognise,
    service,
    sessionTarget,
    checkpoints: checkpoints(d, gitTarget, c.index),
    gitTools: agentGitTools(d, c),
    forgeSource: forgeSource(d, c),
  };
}
export type Area = ReturnType<typeof areaOf>;

/** What a call of the service names. */
interface Names {
  hostId?: string;
  repoId?: string;
  worktreeId?: string;
  /** A note belongs to a checkout or to a pull request. */
  scope?: string;
}

export function projectAreas(base: ProjectsDeps, stop: AbortSignal) {
  const locks = projectLocks();
  const listeners = new Set<() => void>();
  const hosts = new Map<string, Area>();
  const { conn } = base.db;
  const ofRepo = conn.prepare<[string], { host: string | null }>(
    'select host_id as host from repos where id = ?',
  );
  const ofTree = conn.prepare<[string], { host: string | null }>(
    'select r.host_id as host from worktrees w join repos r on r.id = w.repo_id where w.id = ?',
  );
  const mainOf = conn
    .prepare<[string, string], string>(
      'select r.path from worktrees w join repos r on r.id = w.repo_id where r.host_id = ? and r.git = 1 and w.path = ?',
    )
    .pluck();
  const trustOf = (hostId: string | null) =>
    hostId === null || !base.place ? base.trust : base.place(hostId).trust;
  const local = areaOf(base, catalog(base, locks, trustOf), stop, listeners);

  function of(hostId: string | null | undefined): Area {
    if (!hostId || hostId === 'hst_local') return local;
    const known = hosts.get(hostId);
    if (known) return known;
    // Without hosts there is one area, whose own checks refuse the projects of another computer.
    if (!base.place) return local;
    const place = base.place(hostId);
    const membership = hostMembership(place.workspace, base.clock);
    const own = {
      hostId,
      git: verifiedGit(place.git, membership, (root) => mainOf.get(hostId, root)),
      gitDirOf: membership.gitDir,
      privateFolder: place.privateFolder,
      workspace: place.workspace,
      trust: place.trust,
      allowed: place.allowed,
      createParent: place.createParent,
    } satisfies Partial<ProjectsDeps>;
    // Where the folders of a host are is asked for when it is needed: a new host has to say it.
    const d = Object.create(base, {
      ...Object.getOwnPropertyDescriptors(own),
      worktreePath: { get: () => place.worktreePath },
    }) as ProjectsDeps;
    const area = areaOf(d, catalog(d, locks, trustOf), stop, listeners);
    hosts.set(hostId, area);
    return area;
  }
  const byRepo = (id: string) => of(ofRepo.get(id)?.host);
  const byTree = (id: string) => of(ofTree.get(id)?.host);
  function byInput({ hostId, repoId, worktreeId, scope }: Names) {
    if (worktreeId !== undefined) return byTree(worktreeId);
    if (repoId !== undefined) return byRepo(repoId);
    return scope !== undefined && !scope.startsWith('pr:') ? byTree(scope) : of(hostId);
  }
  const names = Object.keys(local.service) as (keyof ProjectService)[];
  const service = Object.fromEntries(
    names.map((name) => [
      name,
      (input: Names, caller: never) => {
        const method = byInput(input ?? {}).service[name] as (
          input: Names,
          caller: never,
        ) => unknown;
        return method(input, caller);
      },
    ]),
    // Each method keeps the input and the answer that it has in every area.
  ) as unknown as ProjectService;

  return {
    local,
    of,
    byRepo,
    byTree,
    service,
    all: () => [local, ...hosts.values()],
    /** The hosts with trusted projects that are connected now. */
    connected() {
      const ids = conn
        .prepare("select distinct host_id from repos where host_id is not null and trust='trusted'")
        .pluck()
        .all() as string[];
      return ids.filter((id) => base.place?.(id).up()).map((id) => of(id));
    },
    onHeadChanged(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
