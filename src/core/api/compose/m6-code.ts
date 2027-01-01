import { join } from 'node:path';
import type { SecretRef } from '@koda/contracts/entities/vault';
import { parseBridgeResult } from '@koda/contracts/host-bridge';
import { createProjects, projectSearch, type CodeService } from '../../code';
import {
  createForgeDispatch,
  createGitSessions,
  type EngineRuns,
  type ConversationsModule,
} from '../../engine';
import { createForge, type ForgeDeps } from '../../forge';
import { KodaError } from '../../kernel';
import type { Secrets } from '../../secrets';
import { createProfileStore } from '../../settings';
import type { VisibleProject } from '../../status';
import type { Storage } from '../../storage';
import type { buildContent } from './content';
import { late } from './late';
import type { CoveredSigning } from './covered';
import { watchedRepositories } from './m10-host-repositories';
import type { HostRunsService } from './m10-host-runs';
import type { HostLinks } from './m10-hosts';
import { hostProjects } from './m10-projects';
import type { HostTerminals } from './m10-terminals';
import type { M3Area } from './m3';
import type { buildConnections } from './m5-connections';
import { codeSessions } from './m6-code-sessions';
import { forgeAccounts } from './m6-forge-accounts';
import { onAccountChange } from './m6-forge-jobs';
import { forgeAuthorization } from './m6-forge-auth';
import { eventRuns } from './m7-event-ports';
import { terminalStatus } from './m6-terminal-status';
import { codeWorkspace } from './m6-workspace';
import type { RunnerArea } from './runner';
import type { TerminalRemote } from '../../terminals';
import { composeTerminals } from './terminals';
import type { Kernel } from './types';

interface Deps {
  hosts: Pick<HostLinks, 'codeHosts' | 'rows' | 'forwards' | 'links' | 'drivers'>;
  hostRuns: HostRunsService;
  signing: CoveredSigning;
  hostTerminals: HostTerminals;
  m3: M3Area;
  connections: ReturnType<typeof buildConnections>;
  content: ReturnType<typeof buildContent>;
  storage: Storage;
  secrets: Secrets;
  runs: EngineRuns;
  engine: ConversationsModule;
  runner: RunnerArea;
  /** The paired devices, for what they type and open (L24 §3.4). */
  devices: TerminalRemote;
  /** Tasks behind issues and pull requests (L17, M7). */
  issues: Pick<ForgeDeps, 'issues' | 'linked' | 'assignee'>;
}
function userSettings(k: Kernel) {
  const profile = createProfileStore(k);
  return {
    userName() {
      const user = profile.get();
      if (!user) throw new KodaError('core.internal');
      return user.name;
    },
    get worktreePath() {
      const selected = k.settings.get('git.worktreePath');
      if (typeof selected === 'string') return selected;
      const home = k.ports.osUser.homeDir;
      if (!home) throw new KodaError('storage.dir_unavailable');
      return join(home, 'Koda', 'worktrees');
    },
    async open(path: string, reveal: boolean) {
      const host = k.ports.hostBridge;
      if (!host) throw new KodaError('core.no_host');
      const method = reveal ? 'os.showItemInFolder' : 'os.openPath';
      const reply = await host.call(method, { path });
      if (!parseBridgeResult('core-to-main', method, reply).success)
        throw new KodaError('core.internal');
    },
  };
}

export function buildCode(k: Kernel, d: Deps) {
  const { m3, content, connections, secrets, runs } = d;
  const owner = late<ReturnType<typeof createProjects>>('projects');
  const project = () => owner.get().access;
  const remote = late<ReturnType<typeof createForge>>('forge');
  const terminals = composeTerminals(
    k,
    m3.procs.processes.spawner,
    d.storage.blobs,
    secrets.redactor,
    project,
    d.hostTerminals,
    d.devices,
  );
  const feedback = codeSessions({
    db: k.db,
    projects: owner.get,
    forge: remote.get,
    dispatch: createForgeDispatch({
      ctx: runs.ctx,
      conversations: d.engine.service,
      untrusted: content.untrusted,
      untilEnded: d.runner.driver.untilEnded,
      stop: (input, principal) => runs.service.stop(input, principal),
    }),
  });
  const identity = forgeAccounts(k);
  const { transport, accounts, catalogue } = connections.knowledge;
  const watched = watchedRepositories(k);
  const resolve: ForgeDeps['resolve'] = (repoId, worktreeId) => {
    const source = watched(repoId) ?? owner.get().forgeSource.resolve(repoId, worktreeId);
    return source ? identity.resolve(source) : null;
  };
  const forge = createForge({
    ...k,
    transport,
    resolve,
    authorize: forgeAuthorization(
      { catalogue, clock: k.clock, transport, cliToken: connections.cliToken },
      accounts,
      // Of one that an install follows there is no copy whose address could have changed.
      async (id, signal) => {
        if (!watched(id)) await owner.get().forgeSource.verify(id, signal);
      },
    ),
    pushed: (id, signal) => owner.get().forgeSource.pushed(id, signal),
    draftPrs: () => k.settings.get('git.draftPrs') !== false,
    hookSecret: (ref) => secrets.store.resolve(ref as SecretRef),
    pullRun: eventRuns(k).ofWorktree,
    run: feedback.run,
    activeAgent: feedback.activeAgent,
    ...d.issues,
  });
  remote.set(forge);
  const unfollow = onAccountChange(k, forge.accountsChanged);
  const user = userSettings(k);
  const projects = createProjects({
    ...k,
    ...codeWorkspace(k, m3, secrets, project, connections.knowledge),
    given: k.config.hostNamespace !== undefined,
    account: identity.account,
    provider: identity.provider,
    forge: forge.projects,
    terminals,
    grants: secrets.paths,
    trust: secrets.projectTrust,
    allowed: content.files.allowed,
    redact: (text) => secrets.redactor.redact(text).text,
    get runTempRoot() {
      return k.runTemp.root();
    },
    get worktreePath() {
      return user.worktreePath;
    },
    hosts: d.hosts.codeHosts,
    place: hostProjects(k, {
      hosts: d.hosts,
      work: d.hostRuns,
      signing: d.signing,
      accounts: connections.knowledge,
      projects: project,
    }),
    userName: user.userName,
    open: user.open,
    sendNotes: feedback.sendNotes,
  });
  owner.set(projects);
  runs.ctx.git = createGitSessions(runs.ctx, project);
  const nativeGit = {
    gitTools: projects.gitTools,
    resolve,
    allowHost: (input: { runId: string; agentId: string; host: string; port: number }) =>
      m3.egress.decide(input).allow,
  };
  m3.tools.registerGit(projects.gitTools, nativeGit);
  m3.tools.registerForge(forge.agentTools, projects.gitTools, connections.policy, {
    hold: (call, signal) => connections.accountWait().hold(call, signal),
    request: (call, signal) => connections.accountWait().request(call, signal),
  });
  const service: CodeService = { ...projects.service, ...forge.service, ...terminals.service };
  const names = k.db.conn.prepare<[string], { name: string }>(
    'SELECT name FROM worktrees WHERE id=?',
  );
  const visibleProject: VisibleProject = ({ repoId, number, pipelineId }) =>
    forge.visible(repoId, {
      ...(number !== undefined ? { number } : {}),
      ...(pipelineId ? { pipelineId } : {}),
    });
  let stopping: Promise<void> | undefined;
  async function shutdown() {
    unfollow();
    const closed = await Promise.allSettled([forge.close(), terminals.close(), projects.close()]);
    if (closed.some((v) => v.status === 'rejected')) k.logger.warn('Project shutdown failed', {});
  }
  return {
    service,
    nativeGit,
    projects,
    terminals,
    forge,
    forgeTarget: resolve,
    visibleProject,
    status: terminalStatus(terminals, (id) => names.get(id)?.name, {
      nameOf: (id) => d.hosts.rows.find(id)?.name,
      forwards: () => d.hosts.forwards.list(),
    }),
    search: { repos: projectSearch(k.db), pulls: forge.search },
    removeWorktrees: async () =>
      (await projects.removeMade()).map(({ name, error }) => ({
        ...{ step: 'workspace', target: name, ok: error === undefined },
        ...(error === undefined ? {} : { errorKey: error }),
      })),
    start() {
      projects.start();
      forge.start();
    },
    close: () => (stopping ??= shutdown()),
  };
}
