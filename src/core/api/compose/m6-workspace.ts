import { dirname, join } from 'node:path';
import type { ProjectAccess, WorkingCopy, ProjectGitDeps } from '../../code';
import { createProjectGit, httpsRepository } from '../../code';
import { KodaError } from '../../kernel';
import { pinRepository } from '../../provider-net';
import { gitDirsOf, type SandboxProfile } from '../../sandbox';
import { inheritedEnvironment, type Secrets } from '../../secrets';
import {
  createLocalWorkspace,
  rootsGuard,
  isWithin,
  type StreamingSpawner,
  type LocalWorkspaceDeps,
  type ScopeGuard,
} from '../../workspace';
import type { buildConnections } from './m5-connections';
import { projectHelper, type Channel } from './m5-knowledge-helper';
import { machineDenylist } from './guardrails';
import type { M3Area } from './m3';
import type { Kernel } from './types';

const denied = () => new KodaError('code.path_denied');

function hookProfile(checkout: WorkingCopy, proxyPort: number): SandboxProfile {
  const { root, mainRoot } = checkout;
  const common = join(mainRoot, '.git');
  const gitDirs = gitDirsOf([root]);
  if (!gitDirs.includes(common)) throw denied();
  const linked = root !== mainRoot;
  if (
    gitDirs.length !== (linked ? 2 : 1) ||
    gitDirs.some((path) => path !== common && dirname(path) !== join(common, 'worktrees'))
  )
    throw denied();
  return {
    readRoots: [mainRoot],
    writeRoots: linked ? [root, common] : [root],
    gitDirs,
    proxyPort,
  };
}

export function gitSpawner(
  k: Pick<Kernel, 'db'>,
  base: StreamingSpawner,
  projects: () => Pick<ProjectAccess, 'sessionTarget'>,
  port: () => Promise<number>,
): StreamingSpawner {
  const match = k.db.conn.prepare<
    [string],
    { id: string; repo_id: string }
  >(`select w.id,w.repo_id from worktrees w join repos r on r.id=w.repo_id
   where r.host_id is null and w.path=? and w.state='ready' limit 2`);
  return {
    async spawn(request) {
      if (request.owner !== 'git' || request.command !== 'git' || request.pty) throw denied();
      if (!request.sandboxed) return base.spawn(request);
      // Confinement needs the shared proxy port. Hooks get no proxy credentials.
      const proxyPort = await port();
      if (!Number.isInteger(proxyPort) || proxyPort <= 0 || proxyPort > 65535) throw denied();
      const matches = match.all(request.cwd);
      const id = matches.length === 1 ? matches[0]?.id : undefined;
      if (!id) throw denied();
      const checkout = projects().sessionTarget(id);
      if (
        checkout.root !== request.cwd ||
        checkout.hostId !== null ||
        checkout.worktreeId !== id ||
        checkout.repoId !== matches[0]?.repo_id
      )
        throw denied();
      return base.spawn({ ...request, profile: hookProfile(checkout, proxyPort) });
    },
  };
}
export function parentCreator(
  local: Pick<LocalWorkspaceDeps, 'clock' | 'token' | 'trashDir' | 'sandbox'>,
  denylist: () => string[],
) {
  return async (path: string, recheck: () => void) => {
    recheck();
    const workspace = createLocalWorkspace({
      ...local,
      guard: (dir, access) => {
        recheck();
        // Only this mkdir operation may visit the existing ancestor of a missing parent.
        if (access !== 'write' || !isWithin(path, dir)) return 'outside_scope';
        return rootsGuard({ readRoots: [], writeRoots: [dir], denylist: denylist() })(dir, access);
      },
    });
    await workspace.mkdir(path);
    recheck();
  };
}
function diskScope(k: Kernel, projects: () => Projects): ScopeGuard {
  const roots = k.db.conn.prepare<
    [],
    { id: string; path: string; state: string }
  >(`select w.id,w.path,w.state from worktrees w join repos r on r.id=w.repo_id
    where r.host_id is null and w.state in ('ready','copying')`);
  const denylist = machineDenylist(k);
  const fold = process.platform !== 'linux';
  return (path, access) => {
    for (const row of roots.all()) {
      if (!isWithin(path, row.path, fold)) continue;
      const resolved =
        row.state === 'copying' ? projects().copyTarget(row.id) : projects().resolve(row.id);
      if (resolved.hostId !== null || resolved.root !== row.path) throw denied();
      return rootsGuard({
        readRoots: [],
        writeRoots: [resolved.root],
        caseInsensitive: fold,
        denylist: denylist(),
      })(path, access);
    }
    return 'outside_scope';
  };
}
export type AccountDeps = Pick<ReturnType<typeof buildConnections>['knowledge'], 'accounts'>;
export type Projects = ProjectAccess & {
  copyTarget(id: string): WorkingCopy;
  assertAccount(repoId: string, accountId: string): void;
};
export function projectTransfers(
  k: Kernel,
  d: AccountDeps,
  projects: () => Pick<Projects, 'assertAccount'>,
  /** On a host the helper is there, and a new clone has no project yet. */
  host?: { channel: Channel },
): ProjectGitDeps['authorize'] {
  return async ({ url, accountId, direction, signal, repoId, recheck }) => {
    signal.throwIfAborted();
    const endpoint = httpsRepository(url);
    const target = await pinRepository(endpoint, k.ports.network?.resolver);
    signal.throwIfAborted();
    if (accountId === undefined) return target;
    if (!repoId && !(host && direction === 'clone')) throw denied();
    const credential = await projectHelper(
      { db: k.db, clock: k.clock, accounts: d.accounts },
      accountId,
      endpoint,
      direction,
      signal,
      async () => {
        await recheck();
        if (repoId) projects().assertAccount(repoId, accountId);
      },
      host?.channel,
    );
    return { ...target, credential };
  };
}
export function codeWorkspace(
  k: Kernel,
  m3: M3Area,
  secrets: Secrets,
  projects: () => Projects,
  accounts: AccountDeps,
) {
  const local = {
    clock: k.clock,
    token: () => k.ids.ulid(),
    trashDir: join(k.config.dataDir, 'trash'),
    sandbox: m3.procs.sandbox.status(),
  };
  const workspace = createLocalWorkspace({
    ...local,
    guard: diskScope(k, projects),
    spawner: gitSpawner(k, m3.streamingSpawner, projects, () => m3.procs.egress.port()),
  });
  const env = {
    ...inheritedEnvironment({
      source: process.env,
      platform: process.platform,
      redactor: secrets.redactor,
    }),
    SSH_AUTH_SOCK: process.env['SSH_AUTH_SOCK'],
    GNUPGHOME: process.env['GNUPGHOME'],
    GPG_TTY: process.env['GPG_TTY'],
    GIT_CONFIG_SYSTEM: process.env['GIT_CONFIG_SYSTEM'],
  };
  const git = createProjectGit({
    workspace,
    env,
    authorize: projectTransfers(k, accounts, projects),
  });
  return { workspace, git, createParent: parentCreator(local, machineDenylist(k)) };
}
