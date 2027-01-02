import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { buildRoleCalls } from './m6-role-call';
import { o200kCount } from '../../context';
import { createLocalWorkspace, rootsGuard } from '../../workspace';
import { createRuntimeScratch } from '../../runtimes';
import { SETTINGS_REGISTRY } from '@koda/contracts/settings';
import { createCliEngine, type CliEngine, type EngineRuns } from '../../engine';
import type { InboxService } from '../../inbox';
import { KodaError } from '../../kernel';
import type { ModelPolicyModule } from '../../model-policy';
import type { Providers } from '../../providers';
import {
  createHostRuntimeDispatch,
  createRuntimeInstalls,
  createRuntimePolicy,
  type InstallDeps,
} from '../../runtimes';
import type { Secrets } from '../../secrets';
import type { Storage } from '../../storage';
import type { UsageLedger } from '../../usage';
import type { ChatModes } from './chat-modes';
import type { CoveredSigning } from './covered';
import { late } from './late';
import type { buildLibraries } from './libraries';
import { endFullAccess } from './m10-bundle-logins';
import { hostBridges, type HostBridgeDeps } from './m10-host-bridge';
import { loginModes } from './m10-host-chain';
import { hostCliFiles } from './m10-host-cli-files';
import type { HostMachines } from './m10-host-machines';
import type { M3Area } from './m3';
import { loginShell } from './login-shell';
import { createM6Bridge, type M6BridgeDeps } from './m6-bridge';
import type { buildCode } from './m6-code';
import { runtimeAccess } from './m6-runtime-access';
import { runtimeNotices } from './m6-runtime-notices';
import { runtimeLeases } from './m6-runtime-lease';
import type { RunnerArea } from './runner';
import type { Kernel } from './types';

interface Deps {
  m3: M3Area;
  runs: EngineRuns;
  modelPolicy: ModelPolicyModule;
  usage: UsageLedger;
  storage: Storage;
  providers: Providers;
  code: ReturnType<typeof buildCode>;
  libraries: ReturnType<typeof buildLibraries>;
  runner: RunnerArea;
  signing: CoveredSigning;
  modes: Pick<ChatModes, 'allowed'>;
  secrets: Secrets;
  inbox: InboxService;
  /** The SSH hosts of the user, which have CLIs and logins of their own. */
  machines: HostMachines;
  hosts: HostBridgeDeps['hosts'];
  hostRuns: HostBridgeDeps['runs'];
  /** A login of a host was found signed in. Its Core may have a run that waits for it. */
  loginFound?: InstallDeps['loginFound'];
}

function runtimeLimit(
  k: Kernel,
  key: 'runtimes.maxProcesses' | 'runtimes.idleProcessMinutes' | 'runtimes.turnCapMinutes',
) {
  const def = SETTINGS_REGISTRY[key];
  const parsed = def.schema.safeParse(k.settings.get(key));
  if (parsed.success) return parsed.data;
  if ('value' in def.default) return def.default.value;
  throw new KodaError('core.internal');
}

/** A run that stands still for an answer of the person (L06 §5.2). */
const WAITING: ReadonlySet<string> = new Set(['waiting_approval', 'waiting_input']);

function workspaceFolder(k: Kernel) {
  const selected = k.settings.get('workspaceFolder');
  if (typeof selected === 'string' && selected) return selected;
  const home = k.ports.osUser.homeDir;
  if (!home) throw new KodaError('storage.dir_unavailable');
  return join(home, 'Koda');
}

/** The desktop makes the logins of a host beside the data of its Core, over SSH. */
function foldersOfHost(k: Kernel) {
  const space = dirname(k.config.dataDir);
  const home = k.ports.osUser.homeDir;
  if (!home) throw new KodaError('storage.dir_unavailable');
  return { logins: join(space, 'cli'), writable: [dirname(dirname(space)), join(home, 'koda')] };
}

function accounts(k: Kernel, d: Deps, engine: () => Pick<CliEngine, 'revoked' | 'loginEnded'>) {
  const { secrets, providers, modelPolicy, libraries, m3, signing } = d;
  const installed = late<ReturnType<typeof createRuntimeInstalls>>('runtime installations');
  const consent = late<ReturnType<typeof createRuntimePolicy>>('runtime consent');
  const access = runtimeAccess({
    db: k.db,
    providers,
    policy: modelPolicy,
    signing,
    modes: d.modes,
    installations: installed.get,
    enforcement: consent.get,
    ...(k.config.hostNamespace === undefined ? {} : { capOf: loginModes(k.db) }),
    skillsSynced: libraries.runtimeFiles.skillsSynced,
  });
  const host = k.ports.runtimeHost,
    env = host?.env ?? {};
  const installs = createRuntimeInstalls({
    ...k,
    bus: k.domainBus,
    redactor: secrets.redactor,
    grants: secrets.paths,
    secrets: secrets.store,
    terminals: d.code.terminals,
    signInNotice: d.code.terminals.signInNotice,
    signInNoticeCleared: d.code.terminals.signInNoticeCleared,
    uuid: randomUUID,
    spawner: m3.procs.processes.spawner,
    rowMac: secrets.rowMac,
    dataDir: k.config.dataDir,
    ...(k.config.hostNamespace === undefined ? {} : { served: foldersOfHost(k) }),
    workspaceFolder: () => workspaceFolder(k),
    discovery: host?.discovery ?? 'disabled',
    env,
    platform: process.platform,
    shell: loginShell(process.platform, env, existsSync),
    enforcement: access.capabilities,
    agentCredential: access.agentCredential,
    sessionCredential: access.sessionCredential,
    remote: d.machines.of,
    loginEnded: (...args) => engine().loginEnded(...args),
    ...(d.loginFound ? { loginFound: d.loginFound } : {}),
    notice: runtimeNotices(k, d.inbox),
  });
  installed.set(installs);
  const policy = createRuntimePolicy({
    ...k,
    platform: process.platform,
    rowMac: secrets.rowMac,
    resolve: access.target,
    revoked(runtime, targetKey) {
      engine().revoked(runtime, targetKey);
      endFullAccess(k.db, d.runs.service)(runtime, targetKey);
    },
  });
  consent.set(policy);
  return { access, installs, policy };
}

export function buildRuntimes(k: Kernel, d: Deps) {
  const { runner, m3, providers, secrets, runs, storage, usage, modelPolicy } = d;
  const engine = late<CliEngine>('runtime engine');
  const { access, installs, policy } = accounts(k, d, engine.get);
  const files = d.libraries.runtimeFiles;
  const hostFiles = hostCliFiles(k, { m3, inputs: files.inputs });
  const leases = runtimeLeases({ runner, m3, code: d.code, files, access, hostFiles });
  const providerFacade = { ...providers.facade, ...providers.attachCli(installs.providers) };
  const roles = buildRoleCalls(k, {
    modelPolicy,
    directory: providers.directory,
    net: runner.runtimes.native(),
    usage,
    installs: () => installs,
    external: () => bridge,
    scratch: createRuntimeScratch,
    workspace: (cwd) =>
      createLocalWorkspace({
        guard: rootsGuard({ writeRoots: [cwd], readRoots: [], denylist: [] }),
        clock: k.clock,
        trashDir: join(cwd, 'trash'),
        sandbox: m3.procs.sandbox.status(),
        token: () => k.ids.ulid(),
      }),
    estimateTokens: o200kCount,
    redactor: secrets.redactor,
    kill: m3.safety.killSwitch,
    budgets: m3.safety.budgets,
  });
  const runStatus = k.db.conn.prepare('select status from runs where id=?').pluck();
  const adapters: M6BridgeDeps['adapters'] = {
    clock: k.clock,
    uuid: randomUUID,
    limits: () => ({
      maxProcesses: runtimeLimit(k, 'runtimes.maxProcesses'),
      idleProcessMinutes: runtimeLimit(k, 'runtimes.idleProcessMinutes'),
      turnCapMinutes: runtimeLimit(k, 'runtimes.turnCapMinutes'),
    }),
    capabilities: installs.capabilities,
    async launch(kind, start, spawn = true) {
      const target = leases.verify(start);
      const launch = await installs.launch(kind, start, spawn ? undefined : null);
      try {
        const current = leases.verify(start);
        if (current !== target || target.runtime !== kind || launch.revision !== target.revision)
          throw new KodaError('runtime.ack_stale');
        return { ...launch, fullAccessAuthorized: target.mode === 'full-access' };
      } catch (error) {
        launch.releaseChild();
        throw error;
      }
    },
    oneShotStart: roles.oneShotStart,
    // The SDK of Copilot needs TCP, and its CLI listens on the host (L05 §5.14.2 step 5).
    forwardCopilot({ hostId }, port) {
      if (!hostId) throw new KodaError('runtime.bridge_forward_refused');
      return d.machines.lend(hostId, port);
    },
    waiting: ({ runId }) => WAITING.has(String(runStatus.get(runId))),
    lifecycle: (start, event) => engine.get().lifecycle(start, event),
    established: (...args) => engine.get().established(...args),
  };
  const helper = k.ports.runtimeHost?.helper;
  const bridge = createM6Bridge(k, {
    roles,
    m3,
    runner: () => runner,
    redactor: secrets.redactor,
    adapters,
    ...(helper ? { helper } : {}),
    hosts: hostBridges(k, {
      ...{ hosts: d.hosts, runs: d.hostRuns, machines: d.machines, files: hostFiles },
    }),
    tokenVia: (start) => installs.tokenVia(start.installation),
    active: (...args) => engine.get().active(...args),
    crossSession: (...args) => engine.get().crossSession(...args),
  });
  const cli = createCliEngine(runs, {
    domainBus: k.domainBus,
    streamRedactor: () => secrets.redactor.stream(k.ids.ulid()),
    runtimes: bridge,
    kind: access.kind,
    authorize: access.authorize,
    followed: k.config.hostNamespace !== undefined,
    lease: leases.lease,
    context: runner.assembly,
    blobs: storage.blobs,
    role: modelPolicy.policy,
    oneShot: roles.oneShot,
    ledger: usage,
    cliUsage: providers.cliUsage,
    runtimeReport: runner.compactions.runtimeReport,
    approvals: m3.safety.approvals,
    toolApprovals: runner.waits,
    cancelInputs: (id, tx) => void m3.toolInputs.inputs.cancelForRun(id, tx),
  });
  engine.set(cli);
  let stopping: Promise<void> | undefined;
  async function shutdown() {
    installs.close();
    d.machines.close();
    try {
      await cli.close();
    } finally {
      await bridge.close();
    }
  }
  return {
    roles,
    installs,
    /** What the Core of a host needs for a login of its own (L05 §5.14.3). */
    hostLogin: createHostRuntimeDispatch({ installs, policy }),
    service: { ...installs.service, ...policy.service },
    subscription: installs.subscriptions,
    providers: providerFacade,
    enforcement: (agentId: string, hostId?: string, sessionId?: string) =>
      access.nativeView(agentId, hostId, sessionId) ??
      policy.enforcement(agentId, hostId, sessionId),
    acknowledged: access.acknowledged,
    recover: cli.recover,
    start() {
      installs.start();
      d.machines.start(installs);
    },
    close: () =>
      (stopping ??= shutdown().catch(() => k.logger.warn('Runtime shutdown failed', {}))),
  };
}
