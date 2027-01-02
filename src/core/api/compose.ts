import {
  inBackground,
  CORE_VERSION,
  KodaError,
  asKodaError,
  dataDirLayout,
  ensureDataDir,
  toIso,
} from '../kernel';
import type { CoreConfig } from '../kernel';
import { MIGRATIONS, acquireDataDirLock, openDb, runMigrations } from '../db';
import type { Db } from '../db';
import { buildCode } from './compose/m6-code';
import { buildRuntimes } from './compose/m6-runtimes';
import { buildConnections } from './compose/m5-connections';
import { chatReferences } from './compose/m5-references';
import { buildAutomations } from './compose/m7-automations';
import { bridgeServices, buildBridges } from './compose/m7-bridges';
import { buildEvents, buildEventSources, eventServices } from './compose/m7-events';
import { buildHosts, hostServices } from './compose/m7-hosts';
import { lateTools } from './compose/m5-dispatch';
import { accessRows } from './compose/m5-checks';
import { requiredIntegrations } from './compose/m5-grants';
import { mcpStoragePaths } from './compose/m5-storage-paths';
import { applyPendingReplacement, readRequest, settleGoBack, storageLayout } from '../storage';
import {
  agentViewFacts,
  modelRefsOverDb,
  noLiveFacts,
  type AgentLive,
  type Agents,
} from '../agents';
import type { ModelPolicyModule } from '../model-policy';
import type { ProviderNet } from '../provider-net';
import { providerNetOf, type Providers } from '../providers';
import { triggerSession, type ConversationsModule, type EngineRuns } from '../engine';
import type { InboxService } from '../inbox';
import type { SearchService } from '../search';
import {
  createRedactor,
  parseVaultArgs,
  redactingLogger,
  runVaultCommand,
  type Vault,
  type VaultCliIo,
} from '../secrets';
import { createLifecycle } from './lifecycle';
import { accessLoaders, idOf } from './compose/access';
import { late } from './compose/late';
import { bootProgressOf, finished, migratedEvent } from './compose/migrate-progress';
import { buildAgents, recoverAgents } from './compose/agents';
import { buildCatalogue } from './compose/catalogue';
import { buildContext } from './compose/context';
import { buildModelPolicy, modelPolicyFacade } from './compose/model-policy';
import { buildApi } from './compose/api';
import { buildCoreObject } from './compose/core-object';
import { buildConversations, buildSearch } from './compose/engine';
import { buildEngineRuns } from './compose/engine-runs';
import { buildChannels, channelDeps } from './compose/m7-channels';
import { listeningOf } from './compose/channel-listening';
import { createChatModes } from './compose/chat-modes';
import { consentHolds, createCoveredSigning, verifiedModelRefs } from './compose/covered';
import { killJobsOnArchive } from './compose/tools';
import { buildLive } from './compose/live';
import { KILL_SWITCH_SHORTCUT_ID } from '../guardrails';
import { buildM3, messageFitsOf } from './compose/m3';
import { createRunActivity } from '../status';
import { createSpend } from '../usage';
import { issueAssignments } from './compose/m7-task-issues';
import { withAgentStats } from './compose/m7-agent-stats';
import { registerRoutineTools } from './compose/m7-routines';
import { buildTasks, type Tasks } from './compose/m7-tasks';
import { registerTeamTools } from './compose/m7-team';
import { buildTaskSync, withTaskSync } from './compose/m7-task-sync';
import { heldPushes } from '../work/sources';
import { searchServices } from './compose/m7-search';
import { outsiders } from './compose/m7-outsiders';
import { buildNotifications } from './compose/m7-notifications';
import { buildNeedsYou } from './compose/needs-you';
import { buildRecovery } from './compose/recovery';
import { buildRunner, fakeModelFacade } from './compose/runner';
import { mediaFacade, mediaHostCall } from './compose/media';
import {
  activeRunsOf,
  agentCovered,
  approvalRow,
  consentingPolicy,
  consentingProviders,
  sessionLogSink,
  settingsCovered,
  switchModelAccessRow,
} from './compose/m3-wiring';
import { buildIdentity, buildKernel } from './compose/kernel';
import { buildDiagnostics } from './compose/m11-diagnostics';
import { buildUpdates } from './compose/m11-updates';
import { buildPermissions } from './compose/m12-permissions';
import { buildPerf } from './compose/m11-perf';
import { buildProviderNet } from './compose/provider-net';
import { buildProviders } from './compose/providers';
import { bootRestore } from './compose/restore';
import { integrityNews } from './compose/integrity-news';
import { buildRowMac } from './compose/row-mac';
import { buildSecrets } from './compose/secrets';
import { buildComputerMemory, buildComputerTools } from './compose/m9-tools';
import { buildSettings } from './compose/settings';
import { bootStorage, buildStorage } from './compose/storage';
import { buildReports } from './compose/m8-reports';
import { createFocusedCode } from './compose/m8-focus';
import { buildStatusParts } from './compose/m8-status';
import { buildDesktop } from './compose/m9-desktop';
import { confirmsUinput } from './compose/m9-wayland';
import { buildBrowser } from './compose/m9-browser';
import { checkRooms } from './compose/m10-host-check';
import type { CoreLinksArea } from './compose/m10-core-links';
import { homeToolSource } from './compose/m10-host-tools-home';
import { desktopHome } from './compose/m10-home';
import { deferredWrites } from './compose/m10-home-inbox';
import { hostDesks } from './compose/m10-computer-desks';
import { deskHere } from './compose/m11-desk-here';
import { hostComputer } from './compose/m10-computer-host';
import { hostHome, patienceOf, type HostHomeArea } from './compose/m10-host-home';
import { hostReads, type HostReads } from './compose/m10-host-reads';
import { hostComputers } from './compose/m10-computer-there';
import { endedLogins } from './compose/m10-host-logins';
import { committedSpend, hostMirror, withMirrors } from './compose/m10-host-mirror';
import { offlineRuns } from './compose/m10-host-offline';
import {
  desktopAutonomy,
  lateHostLink,
  type DesktopAutonomy,
} from './compose/m10-autonomy-desktop';
import { hostsOfWipe } from './compose/m10-cleanup';
import { hostAlone, type AloneArea } from './compose/m10-autonomy';
import { roomAccess } from '../host-side/room';
import { buildHostSide } from './compose/m10-host-side';
import { hostMachines } from './compose/m10-host-machines';
import { buildHostRuns, type HostRunsService } from './compose/m10-host-runs';
import { hostSandboxes } from './compose/m10-host-sandbox';
import { hostTerminals } from './compose/m10-terminals';
import { buildHostLinks, type HostLinks } from './compose/m10-hosts';
import { servedByHost } from './compose/m10-host-served';
import { onThisComputer } from './compose/m10-project-trust';
import { callApprovals, callCard, lateDeviceCalls } from './compose/m10-device-calls';
import { buildRemote, type RemoteAccess } from './compose/m10-remote';
import { watchPermissions } from './compose/m9-permission-news';
import { buildSessions, type SessionsArea } from './compose/m9-sessions';
import { buildRepairs, type Repairs } from './compose/m11-repairs';
import { buildUsageUpkeep } from './compose/m8-usage';
import { buildUsage, callCostOf, priceRulesOf } from './compose/usage';
import { buildAgentTransfer } from './compose/agent-transfer';
import { buildLibraries } from './compose/libraries';
import { buildContent } from './compose/content';
import { mediaPolicy } from './compose/media-policy';
import { canUseScreen } from '../computer';
import { o200kCount } from '../context';
import type { Core, CoreOverrides, CorePorts, Opened } from './compose/types';

export {
  BOOT_STABLE_AFTER_MS,
  type BootFacts,
  type BootProgress,
  type ClientInfo,
  type Core,
  type CoreOverrides,
  type CorePorts,
  type CoreNetwork,
  type CoreStopReason,
} from './compose/types';

const abandonHooks = new WeakMap<Core, () => void>();
const vaults = new WeakMap<Core, Vault>();
/** How long a quit waits for background jobs, inside the margin of the drain (L08 §5.6). */
const JOBS_DRAIN_MS = 2_000;
/** What a run may take to put its state away before all data is deleted (L02 §5.11 step 1). */
const WIPE_DRAIN_MS = 5_000;
const computers = new WeakMap<Core, SessionsArea>();

const coreLinks = new WeakMap<Core, CoreLinksArea>();

/** The links with the Cores of hosts, for composed tests (not exported from `index.ts`). */
export function coreLinksOf(core: Core): CoreLinksArea {
  const links = coreLinks.get(core);
  if (!links) throw new KodaError('core.internal', { detail: 'the links are not composed' });
  return links;
}

const autonomies = new WeakMap<Core, DesktopAutonomy>();
/** "Run on its own" of a Core, for composed tests (not exported from `index.ts`). */
export const autonomyOf = (core: Core): DesktopAutonomy | undefined => autonomies.get(core);

const homes = new WeakMap<Core, HostHomeArea>();

/** What the Core of a host asks its desktop with, for composed tests (not exported). */
export const hostHomeOf = (core: Core): HostHomeArea | undefined => homes.get(core);

/** The computer sessions of a Core, for composed tests (not exported from `index.ts`). */
export const computerOf = (core: Core): SessionsArea | undefined => computers.get(core);

/**
 * `koda-core vault init|change-passphrase` (L01 §5.13, L03 §5.1) against an open Core's vault.
 * `argv` starts at `vault`; anything else fails `core.invalid_config` (exit 2).
 */
export async function runVaultCli(core: Core, argv: readonly string[], io: VaultCliIo) {
  const vault = vaults.get(core);
  if (!vault) throw new KodaError('core.internal', { detail: 'vault not composed' });
  await runVaultCommand(parseVaultArgs(argv), vault, io);
}

/**
 * Releases a Core's database and lock without the clean-shutdown mark, as process death does
 * (tests of crash recovery; not exported from `index.ts`).
 */
export function abandonCore(core: Core): void {
  abandonHooks.get(core)?.();
}

/**
 * Boots a Core from injected ports (L01 §5.2 steps 2–9): lock the data dir, open and migrate the
 * database, record the boot, wire the modules and the router. Throws a `KodaError`; anything
 * acquired before the failure is released.
 */
export function openCore(
  config: CoreConfig,
  ports: CorePorts,
  overrides: CoreOverrides = {},
): Core {
  const boot = prepareCore(config, ports, overrides);
  try {
    boot.restore()?.local();
    return boot.open().start();
  } catch (error) {
    return boot.abort(error);
  }
}

/** Desktop can require a Keychain round trip before the staged database becomes active. */
export async function openCoreWithRestore(
  config: CoreConfig,
  ports: CorePorts,
  overrides: CoreOverrides = {},
): Promise<Core> {
  const boot = prepareCore(config, ports, overrides);
  let opened: ReturnType<typeof boot.open> | undefined;
  try {
    await boot.restore()?.desktop();
    opened = boot.open();
    await opened.recover();
    const core = opened.start();
    // The caller says `ready` first (L01 §5.2 step 10).
    setImmediate(opened.afterReady);
    return core;
  } catch (error) {
    if (!opened) return boot.abort(error);
    await opened.abort();
    throw asKodaError(error);
  }
}

function prepareCore(config: CoreConfig, ports: CorePorts, overrides: CoreOverrides) {
  const { clock, logger } = ports;
  const startedAt = clock.now();
  const appVersion = config.appVersion ?? CORE_VERSION;
  const layout = dataDirLayout(config.dataDir);
  ensureDataDir(layout);
  const storage = storageLayout(layout.root);
  const migrations = ports.migrations ?? MIGRATIONS;
  const known = new Set(migrations.map((m) => m.id));
  const lock = acquireDataDirLock(layout, {
    pid: process.pid,
    startedAt: toIso(clock.now()),
    kind: config.flavour,
    coreVersion: appVersion,
    devAttach: false,
  });
  let db: Db | undefined;
  // A restore copies whole databases before anything else, which can take minutes (R5668).
  const restoring = readRequest(storage) !== undefined;
  const recovery = (step: 0 | 1) => {
    if (restoring) ports.bootProgress?.({ phase: 'recovery', step, of: 1 });
  };
  function open() {
    // L02 §4.4, §5.11: finish a committed replacement or wipe before the database opens.
    const wiped = applyPendingReplacement(
      storage,
      () => mcpStoragePaths({ config, ports, overrides }).root,
    );
    settleGoBack(storage, { appVersion, known, logger });
    db = openDb(layout.db, { clock, logger });
    recovery(1);
    // Step 5 (L01 §5.2), with `boot.progress` for the backup and each migration as it starts.
    const onStep = bootProgressOf(ports.bootProgress);
    const migrated = runMigrations(db, {
      migrations,
      appVersion,
      clock,
      logger,
      backupDir: layout.preMigrateBackups,
      updateBackupDir: storage.backups,
      onMigrated: migratedEvent(db, ports),
      dbFile: layout.db,
      ...(ports.freeDiskBytes ? { freeDiskBytes: ports.freeDiskBytes } : {}),
      ...(onStep ? { onStep } : {}),
    });
    finished(ports, migrated.applied);
    const opened = { appVersion, layout, lock, db, schemaHead: migrated.head, startedAt, wiped };
    return compose(config, ports, overrides, opened);
  }
  return {
    restore() {
      recovery(0);
      return bootRestore(storage, ports, known);
    },
    open,
    abort(error: unknown): never {
      db?.close();
      lock.release();
      throw asKodaError(error);
    },
  };
}

/** Wires the modules in the M1 and M2 breakdown §2.5 order, then the API and the `Core` object. */
function compose(config: CoreConfig, ports: CorePorts, overrides: CoreOverrides, opened: Opened) {
  // L03 §5.6: one redactor masks every line the Core logs, the interceptor's included.
  const redactor = ports.redactor ?? createRedactor();
  const logger = ports.redactor ? ports.logger : redactingLogger(ports.logger, redactor);
  const k = buildKernel(config, { ...ports, logger, redactor }, overrides, opened);
  // M11 (D1): before the first module, so that the statements of each of them are seen.
  const perf = buildPerf(k);
  // Step 8 of L01 §5.2: a test's recording stand-in for L06 recovery; the real one runs at the
  // M3 step 11 below, once every module it drives is wired. Jobs recovery is storage's.
  overrides.recovery?.recover({
    previousShutdown: k.facts.previousShutdown,
    previousBootStable: k.facts.previousBootStable,
    bootId: k.facts.bootId,
  });
  // Filled once the router exists: only procedures with a real handler are advertised.
  let capabilities: readonly string[] = [];
  const identity = buildIdentity(k, () => capabilities);

  const agentsLate = late<Agents>('agents');
  const engineLate = late<ConversationsModule>('conversations');
  const searchLate = late<SearchService>('search');
  const repairsLate = late<Repairs>('repairs');
  const inboxLate = late<InboxService>('inbox');
  // M2 (breakdown §2.5): providers is read late by the catalogue, the ledger, provider-net and
  // storage's import sanitizer; provider-net by the catalogue; model-policy by providers' hooks.
  const providersLate = late<Providers>('providers');
  const netLate = late<ProviderNet>('provider-net');
  const policyLate = late<ModelPolicyModule>('model-policy');
  const secrets = buildSecrets(k, redactor);
  // M3 step 2 (M): COVERED_ROWS, the one-time seal and the load at unlock (breakdown §2.5); every
  // owner signs through the one adapter over M's registry and protocol (`compose/covered.ts`).
  const integrity = buildRowMac(k, secrets);
  const signing = createCoveredSigning({
    db: k.db,
    registry: secrets.coveredRows,
    vault: secrets.vault,
  });
  const chatModes = createChatModes({ ...k, signing });
  const engineRunsLate = late<EngineRuns>('engine-runs');
  const agentLiveLate = late<AgentLive>('agent-live');
  const contentLate = late<ReturnType<typeof buildContent>>('content');
  const librariesLate = late<ReturnType<typeof buildLibraries>>('libraries');
  const connectionsLate = late<ReturnType<typeof buildConnections>>('connections');
  const eventsLate = late<ReturnType<typeof buildEvents>>('events');
  const bridgesLate = late<ReturnType<typeof buildBridges>>('bridges');
  const taskSyncLate = late<ReturnType<typeof buildTaskSync>>('task sync');
  const automationsLate = late<ReturnType<typeof buildAutomations>>('automations');
  const browserLate = late<ReturnType<typeof buildBrowser>>('browser');
  const remoteLate = late<RemoteAccess>('remote');
  const endWorkLate = late<(budgetMs: number) => Promise<void>>('work');
  const storage = buildStorage(k, {
    m5: {
      removeVendorHooks: () => eventsLate.get().removeVendorHooks(),
      stopWork: () =>
        endWorkLate
          .get()(WIPE_DRAIN_MS)
          .finally(() => connectionsLate.get().storage.stopMcp()),
      mcpRevokeAll: () => connectionsLate.get().storage.mcpRevokeAll(),
      integrationsRevokeAll: () => connectionsLate.get().storage.integrationsRevokeAll(),
      devicesRevokeAll: () => remoteLate.get().revokeAll(),
      hostsWipeRemoteData: () =>
        hostsOfWipe(k, { links: hostLinksLate.get(), autonomy: () => autonomyLate.value })(),
      removeWorktrees: () => codeLate.get().removeWorktrees(),
    },
    libraryPaths: (id) => librariesLate.get().pathsHeldOpen(id),
    content: contentLate,
    purgeTrash: () => m3.tools.purge(),
    secrets,
    search: searchLate,
    repairs: repairsLate,
    inbox: inboxLate,
    providers: providersLate,
    signing,
    runs: engineRunsLate,
  });
  const settings = buildSettings(k, agentsLate, engineLate, {
    signing,
    covered: settingsCovered(signing, k.settings),
    activeRuns: activeRunsOf(k),
  });

  // --- M2, steps 2 to 6 of the breakdown §2.5. Step 1 (`k.domainBus`) is in `buildKernel`, step 7
  // (the facades and the `providers.setDefault` loader) in `buildApi` below, step 8 (providers'
  // import sanitizer, L02 AC 41) in `buildStorage`. Every port between them is the real one. ---
  // 2. catalogue: bundled snapshot, `CatalogueFetch` from provider-net, rows from providers.
  const catalogue = buildCatalogue(k, { settings, net: netLate, providers: providersLate });
  // M3 step 7 (X) is built here, before usage: the ledger counts a call without usage with X's
  // estimator; `chat.slashCommands` reads the engine late.
  const context = buildContext(k, {
    engine: engineLate,
    skills: (...args) => librariesLate.get().skills.commands(...args),
    profileOf: (id) => providersLate.get().directory.model(id)?.profile,
    supportsCompact: (runtime, sessionId) =>
      engineRunsLate.get().ctx.cli?.supports(runtime, sessionId) ?? false,
    skillsSynced: (input) => librariesLate.get().runtimeFiles.skillsSynced(input),
  });
  // 3. usage: catalogue price rules by model id through providers' directory; `isLocal`.
  const usage = buildUsage(k, {
    catalogue,
    providers: providersLate,
    estimator: context.estimator,
  });
  const served = servedByHost(k);
  // 4. provider-net: vault, redactor, ledger, effort, model targets and user hosts (providers).
  const providerNet = buildProviderNet(k, {
    pin: (agentId, modelId) => policyLate.get().pin(agentId, modelId),
    secrets,
    redactor,
    usage,
    catalogue,
    providers: providersLate,
    desktopServer: served?.desktopServer,
  });
  netLate.set(providerNet);
  // 5. providers: the one `AgentModelRefs` of the agents table, model-policy's hooks (late).
  // Covered consents are read through M's verification (adv-m3 tools #2, `compose/covered.ts`).
  const agentRefs = verifiedModelRefs(
    modelRefsOverDb({ db: k.db, feed: k.feed, clock: k.clock }),
    signing,
  );
  const providers = buildProviders(k, {
    secrets,
    storage,
    catalogue,
    net: providerNet,
    agentRefs,
    policy: policyLate,
    rotationConsent: (id) => consentHolds(signing, 'provider_credentials', id, 'rotate_on_limit'),
  });
  providersLate.set(providers);
  // 6. model-policy over providers' directory; agents and the engine consume its checks.
  const localPolicy = buildModelPolicy(k, {
    installs: () => cliLate.get().installs,
    directory: providers.directory,
    agentRefs,
    crossingConsent: () => consentHolds(signing, 'model_defaults', '1', 'fallback_allow_crossing'),
  });
  // M10 (C1): a host works for its desktop alone, with what a run brings along (L24b §5.15).
  // M10 (C3): its tools that work on what the desktop keeps (L24b §5.19).
  const asks = served ? hostHome(k) : undefined;
  const ofDesktop = (own: Parameters<typeof homeToolSource>[1]) =>
    asks ? homeToolSource(k, own, asks.home) : own;
  // M10 (D1b): the browser and the screen of a host (L23 §5.11).
  const ofHost =
    served && asks && hostComputer(k, { fills: served.fills, home: asks.home, redactor });
  const modelPolicy = served?.policy(localPolicy) ?? localPolicy;
  policyLate.set(modelPolicy);
  // --- end M2 ---
  // --- M3 (breakdown §2.5). Steps 4–6 (P, T, U, G, A) in `compose/m3.ts`, 7 (X) above, 8 (S)
  // below. Wave 2 adds 9 (runner, N), 10 (needs-you, A; status and live, L) and 11 (recovery, V). ---
  // M3 step 10 (L), the part A and the tray read first: `Spend` over the ledger, the run counts.
  const spend = createSpend({ db: k.db });
  const computerLate = late<SessionsArea>('computer');
  const codeLate = late<ReturnType<typeof buildCode>>('code');
  const workActivity = createRunActivity({
    db: k.db,
    activeTerminals: () => (codeLate.isSet() ? codeLate.get().terminals.activeCount() : 0),
    activeComputerUse: () => computerLate.isSet() && computerLate.get().sessions.live().length > 0,
    keepAwake: () => k.settings.get('keepAwake') !== false,
    linked: (hostId) =>
      hostLinksLate.isSet() && hostLinksLate.get().cores.current(hostId) !== undefined,
  });
  const runActivity = () => {
    const activity = workActivity();
    return remoteLate.isSet() ? remoteLate.get().activity(activity) : activity;
  };
  const sessionTarget = (id: string) => codeLate.get().projects.access.sessionTarget(id);
  const deviceCalls = lateDeviceCalls(remoteLate);
  const cliLate = late<ReturnType<typeof buildRuntimes>>('runtimes');
  const hostRunsLate = late<HostRunsService>('host runs');
  const hostLinksLate = late<HostLinks>('hosts');
  const dynamic = lateTools(() => connectionsLate.get().dynamic);
  const autonomyLate: { value?: DesktopAutonomy } = {};
  const aloneLate = late<AloneArea>('automations of a host');
  const hostReadLate = late<HostReads>('reads of a host');
  const m3 = buildM3(k, {
    runtimeEnforcement: (...args) => cliLate.get().enforcement(...args),
    sessionTarget,
    hosts: () => hostRunsLate.get().ground,
    hostSandboxes: hostSandboxes(() => hostLinksLate.get().rows),
    modes: { ...chatModes, acknowledged: (...args) => cliLate.get().acknowledged(...args) },
    dynamic: ofDesktop(served?.given(dynamic) ?? dynamic),
    ...(served ? { offered: served.offered, shellEnv: served.shellEnv } : {}),
    ...(asks ? { divert: asks.divert } : {}),
    onResolved: (tx, id) => librariesLate.get().resolveApproval(tx, id),
    clickedByPerson: (clickAt) => computerLate.get().clickedByPerson(clickAt),
    remoteCalls: deviceCalls.answers,
    secrets,
    signing,
    storage,
    catalogue,
    providers: providersLate,
    engineRuns: engineRunsLate,
    spend,
    caps: served
      ? { capsOf: served.capsOf, linkedApprovals: served.approvals }
      : {
          committed: committedSpend(k.db, spend),
          linkedApprovals: {
            copyAnswered: (...answer) => mirror?.answered(...answer),
            again: (...what) => mirror?.again(...what),
          },
        },
    activity: runActivity,
    replyThere: (...answer) => mirror?.reply(...answer),
  });
  // L09 §5.16: the global shortcut of the kill switch (not in safe mode, and headless has no main).
  const killKeys =
    k.ports.hostBridge && !k.config.safeMode
      ? settings.holdShortcut(KILL_SWITCH_SHORTCUT_ID)
      : undefined;

  const models = mediaPolicy({
    db: k.db,
    clock: k.clock,
    directory: providers.directory,
    activeModel: (id) => agentRefs.get(id)?.modelId,
    policy: modelPolicy.policy,
    cost: callCostOf(catalogue, providersLate, () => k.clock.now()),
    rules: priceRulesOf(catalogue, providersLate),
    budgets: m3.safety.budgets,
    kill: m3.safety.killSwitch,
    net: providerNet,
    estimateTokens: o200kCount,
  });
  const there = served ? undefined : hostComputers(k, storage.blobs);
  const mirror = there && hostMirror(k, storage.blobs, there);
  const content = buildContent(k, {
    ...(mirror ? { arrive: mirror.arrive, readHost: mirror.read } : {}),
    mcpResource: (...a) =>
      connectionsLate
        .get()
        .frames.get()
        .mcpResource(...a),
    mcpApp: (...a) =>
      connectionsLate
        .get()
        .frames.get()
        .canRead(...a),
    storage,
    secrets,
    settings,
    agents: agentsLate,
    m3,
    models,
    runs: engineRunsLate,
    signing,
    guarded: () => runner.guarded,
  });
  contentLate.set(content);
  const connections = buildConnections(k, {
    ...(served ? {} : { hostLink: lateHostLink(() => autonomyLate.value) }),
    hostMcp: () => ({ hosts: hostLinksLate.get(), runs: hostRunsLate.get(), procs: m3.procs }),
    storage,
    content,
    m3,
    signing,
    secrets,
    events: {
      watched: (id) => eventsLate.get().reads(id),
      writes: () => eventsLate.get().writes,
      accountRemoving(tx, accountId) {
        automationsLate.get().accountRemoving(tx, accountId);
        eventsLate.get().accountRemoving(tx, accountId);
        bridgesLate.get().accountRemoving(tx, accountId);
        taskSyncLate.get().onAccountRemoving(tx, accountId);
      },
    },
    git: () => codeLate.get().nativeGit,
    projects: () => (codeLate.isSet() ? codeLate.get().projects.trustedProjects() : []),
  });
  connectionsLate.set(connections);
  const libraries = buildLibraries(k, {
    roleCalls: () => cliLate.get().roles,
    triggerSession,
    sessionTarget,
    profileOf: (id) => providers.directory.model(id)?.profile,
    required: requiredIntegrations(connections.policy),
    integrations: connections.knowledge,
    storage,
    content,
    m3,
    policy: modelPolicy.policy,
    net: providerNet,
    models,
    secrets,
    guarded: () => runner.guarded,
    runs: engineRunsLate,
  });
  librariesLate.set(libraries);
  const agents = buildAgents(k, {
    routines: {
      adopt: (tx) => void automationsLate.get().adopt(tx),
      copy: (...copied) => {
        automationsLate.get().copyRoutines(...copied);
      },
    },
    grants: connections.policy.agentGrants,
    owners: {
      async removeAgentServers(id, actor) {
        await connections.removeAgentServers(id, actor);
        // M9 (L23 §5.2): the agent's own browser profile goes with it.
        await browserLate.get().profiles.removeOfAgent(id);
      },
      skills: libraries.skills.agents,
      memory: libraries.memory,
      knowledge: libraries.knowledge,
      accounting: storage.accounting,
      artifacts: content.artifacts,
    },
    secrets,
    settings,
    engine: engineLate,
    catalog: modelPolicy.catalog,
    budgets: m3.safety.budgets,
    // S's run control (L10 `agents.runs`): active runs and cancelling them on archive or pause.
    runs: {
      activeRuns: (agentId) => engineRunsLate.get().runControl.activeRuns(agentId),
      cancelRuns: (agentId, tx) => engineRunsLate.get().runControl.cancelRuns(agentId, tx),
    },
    covered: agentCovered(k, signing),
    // L10 §5.6 (adv-m3 renderer #1): the views show `agents.live`'s own facts, never invented ones.
    live: {
      forAgent: (agent) => {
        if (!agentLiveLate.isSet()) return noLiveFacts.forAgent(agent);
        return agentViewFacts(agentLiveLate.get().factsOf(agent));
      },
      forAgents: (list) => {
        if (!agentLiveLate.isSet()) return new Map();
        const all = agentLiveLate.get().factsOfAll(list);
        return new Map([...all].map(([id, facts]) => [id, agentViewFacts(facts)]));
      },
    },
  });
  agentsLate.set(agents);

  const engine = buildConversations(k, {
    agents,
    storage,
    modelCheck: modelPolicy.modelCheck,
    requireWorktree: sessionTarget,
    requireHost: (id) => {
      hostLinks.requireTarget(id);
    },
  });
  engineLate.set(engine);
  // M3 step 8 (S): sessions, runs, log, scheduler, session streams.
  const engineRuns = buildEngineRuns(k, {
    skills: libraries.skills.commands,
    attachments: content.uploads.attachments,
    agents,
    engine,
    settings,
    modelCheck: modelPolicy.modelCheck,
    killSwitch: m3.safety.killSwitch,
    citations: libraries.knowledge.citations,
    onFinished(runId) {
      libraries.finishRun(runId);
      served?.onFinished(runId);
      asks?.home.onFinished();
      if (hostReadLate.isSet()) hostReadLate.get().finishRun(runId);
    },
    ...(served
      ? {
          link: {
            ...served,
            mirrorFiles: content.uploads.mirrored,
            mirrorArtifacts: content.artifacts.mirrored,
          },
        }
      : {}),
    ...(mirror ? { link: mirror.link(content.uploads.mirrored, content.artifacts.mirrored) } : {}),
    onCancelled(runId, tx) {
      m3.safety.approvals.cancel({ runId }, 'run_stopped', tx);
      m3.toolInputs.inputs.cancelForRun(runId, tx);
    },
    taint: m3.guardrails.policy.taint,
    messageFits: messageFitsOf(k, context, providersLate),
    messageIndex: {
      matches: (conversationId, q, limit) =>
        searchLate.get().messageMatches(conversationId, q, limit),
    },
    storage,
    hostFiles: (id) => hostRunsLate.get().rewindFiles(id),
    channels: channelDeps(k, {
      ...{ policy: modelPolicy.policy, redactor },
      ...(served
        ? { installed: (...who) => aloneLate.get().autonomy.delegates.place(...who) }
        : {
            listen: listeningOf(k, {
              roleCalls: () => cliLate.get().roles,
              policy: modelPolicy.policy,
            }),
          }),
    }),
  });
  engineRunsLate.set(engineRuns.runs);
  const runsOfDesktop = served?.serve({
    ...{ engine: engineRuns.runs, storage, secrets, skills: libraries.skills },
    ...{ safety: m3.safety, questions: m3.toolInputs.inputs },
    ...{ net: providerNetOf(providerNet), connections },
    checkouts: { register: (checkout) => codeLate.get().projects.given.register(checkout) },
    programs: () => cliLate.get().installs,
  });
  // M10 (C4): what a host does while its desktop is away (L24b §5.33).
  const alone =
    runsOfDesktop &&
    hostAlone(k, {
      ...{ engine: engineRuns.runs, snapshot: runsOfDesktop.snapshot, storage, secrets },
      moreToSpend: runsOfDesktop.moreToSpend,
      killSwitch: m3.safety.killSwitch,
      catalogue: () => connections.carried.catalogue,
      remote: () => remoteLate.get(),
      ran: runsOfDesktop.onAutomationRun,
    });
  if (alone) aloneLate.set(alone);
  // M7 (C1): channels and workers (L19) over the engine's module.
  const channels = buildChannels(k, { runs: engineRuns.runs, tools: m3.tools });
  registerTeamTools(k, {
    agents,
    members: engineRuns.runs.channels.members,
    policy: m3.guardrails.policy,
    tools: m3.tools,
  });
  recoverAgents(k, agents);
  m3.toolInputs.sessionLog.set(sessionLogSink(engineRunsLate));
  // --- M3 step 9 (N): the native runtime and the run driver over S, X, T, U, G and A. ---
  const hostRead =
    asks &&
    hostReads(k, {
      ...{ home: asks.home, raise: asks.raise, memory: libraries.memory, blobs: storage.blobs },
      knowledge: libraries.knowledge,
      carried: (runId) => aloneLate.get().autonomy.carried(runId),
    });
  if (hostRead) hostReadLate.set(hostRead);
  const runner = buildRunner(k, {
    roleCalls: () => cliLate.get().roles,
    connectedSearch: connections.connectedSearch,
    content,
    libraries: {
      ...libraries.resources,
      ...chatReferences(k, { catalogue: connections.catalogue, tools: m3.tools }),
    },
    ...(hostRead ? { reads: hostRead.resources } : {}),
    secrets,
    storage,
    catalogue,
    providers: providersLate,
    net: providerNet,
    usage,
    context,
    modelPolicy,
    m3,
    engineRuns: engineRuns.runs,
    hosts: hostRunsLate.get,
    ...(asks ? { home: asks.home } : {}),
    linkedAt: served?.linkedAt,
    vendorWrites: {
      wrote: (stepId) => eventsLate.get().writes.wrote(stepId),
      record: (tx, stepId) => eventsLate.get().writes.record(tx, stepId),
    },
  });
  asks?.connect({
    ...{ engine: engineRuns.runs, policy: m3.guardrails.policy, sent: context.sentResults },
    reads: hostReadLate.get(),
    installed: (...who) => aloneLate.get().autonomy.delegates.has(...who),
    wait: () => patienceOf(m3.safety.limits.get()),
    killed: () => m3.safety.killSwitch.isEngaged(),
  });
  const tasksLate = late<Tasks>('tasks');
  // M10 (B1): the hosts of the user and their links (L24b).
  const hostLinks = buildHostLinks(k, {
    secrets,
    signing,
    procs: m3.procs,
    listeners: () => (codeLate.isSet() ? codeLate.get().terminals.hostListeners() : []),
    async endOn(hostId) {
      await connections.carried.launcher.stopHost(hostId);
      if (codeLate.isSet()) await codeLate.get().terminals.closeHost(hostId);
    },
  });
  hostLinksLate.set(hostLinks);
  // M10 (D1b): the screens of the hosts (L23 §5.11).
  const desks = hostDesks(k, hostLinks);
  const hostRuns = buildHostRuns(k, {
    ...{ hosts: hostLinks, m3, secrets, storage, runner },
    engine: engineRuns.runs,
  });
  hostRunsLate.set(hostRuns);
  // M10 (C1): the runs on hosts that have a Core of their own (L24b §4.5).
  const mirrored = mirror?.build({
    ...{ m3, signing, secrets, storage, providers, catalogue, policy: modelPolicy },
    ...{ skills: libraries.skills, memory: libraries.memory, files: content.uploads.mirrored },
    knowledge: libraries.knowledge,
    grants: connections.hostGrants,
    checkout: (id: string) => codeLate.get().projects.trustedCheckout(id),
    ...{ engine: engineRuns.runs, links: hostLinks, runs: hostRuns, titles: runner.titles },
    ...{ net: providerNetOf(providerNet), usage, connections, desks },
    runtimes: () => cliLate.get(),
  });
  // M10 (C4): "Run on its own" (L24b §5.33). A host has the other half of it.
  if (mirrored) {
    autonomyLate.value = desktopAutonomy(k, {
      ...{ m3, signing, secrets, links: hostLinks, net: providerNet },
      ...{ grants: connections.hostGrants, grantsOf: connections.policy.agentGrants },
      remote: () => remoteLate.get(),
      installs: mirrored.installs,
    });
    mirrored.installs.connect(autonomyLate.value);
  }
  // M10 (C3): what those runs ask of this desktop (L24b §5.19).
  const home =
    mirrored && !overrides.hosts
      ? desktopHome(k, {
          ...{ links: hostLinks, mirrored, engine: engineRuns.runs, m3, storage },
          ...{ memory: libraries.memory, knowledge: libraries.knowledge },
          ...{ dynamic: connections.dynamic, files: content.uploads.mirrored },
          ...{ redactor, secrets, directory: providers.directory },
          net: providerNetOf(providerNet),
        })
      : undefined;
  const tabsOfHosts = hostTerminals(k, hostLinks, hostRuns);
  const code = buildCode(k, {
    ...{ hosts: hostLinks, hostRuns, signing },
    hostTerminals: tabsOfHosts,
    devices: deviceCalls.terminals,
    issues: issueAssignments(k, {
      tasks: tasksLate.get,
      code: codeLate.get,
      conversations: engine.service,
    }),
    engine,
    runs: engineRuns.runs,
    runner,
    connections,
    m3,
    storage,
    content,
    secrets,
  });
  mirrored?.installs.projects(code.forgeTarget);
  codeLate.set(code);
  // M9 (L23 §5.1, §5.2): the browser and its profiles. Nothing starts before the first use.
  const browser = buildBrowser(k, {
    m3,
    runs: engineRuns.runs,
    terminals: code.terminals,
    forwards: hostLinks.forwards,
    screen: ofHost?.window,
  });
  browserLate.set(browser);
  // M9 (L23 §4.1): the sessions, which are the only way to a page or to the screen.
  const desktop = buildDesktop(
    k,
    settings,
    secrets.store,
    () => computer.sessions.endAll('stopped_by_user', { kind: 'desktop' }),
    () => computer.sessions.live().some(({ kind }) => kind === 'desktop'),
  );
  const deskOfHost = ofHost && deskHere(k, ofHost.look, m3.procs.processes.spawner);
  const screenHost = overrides.desktop ?? desktop.platform ?? deskOfHost;
  async function closeScreens() {
    desktop.close();
    desks.close();
    await deskOfHost?.close();
  }
  const pageMemory = buildComputerMemory(k, {
    ...{ redactor, store: secrets.store, vault: ofHost?.vault },
  });
  const ownScreen = screenHost && watchPermissions(k, screenHost, inboxLate);
  const computer = buildSessions(k, {
    m3,
    engine: engineRuns.runs,
    runner,
    storage,
    directory: providers.directory,
    browser,
    desktop: ownScreen,
    maskOf: pageMemory.maskOf,
    addressOf: pageMemory.addressOf,
    ...{ there, desks },
  });
  computerLate.set(computer);
  ofHost?.connect(computer.sessions);
  there?.connect({ cores: hostLinks.cores, show: computer.show });
  // M9 (L23 §3.2, §5.8, §5.9): the tools of a page and of the screen, and the take-over.
  const computerTools = buildComputerTools(k, {
    ...{ memory: pageMemory, ofHost: ofHost?.tool, there },
    m3,
    redactor,
    storage,
    content,
    browser,
    computer,
    screen: (hostId) =>
      hostId ? desks.has(hostId) : screenHost !== undefined && canUseScreen(screenHost),
  });
  const computerServices = there?.with(computer.services.computer) ?? computer.services.computer;
  // --- end step 9 ---
  const { search, inbox } = buildSearch(k, {
    projects: code.search,
    artifacts: content.artifacts.search,
    agents,
    engine,
    messages: engineRuns.runs.messageSearch,
  });
  searchLate.set(search);
  inboxLate.set(inbox);
  // M10 (B3b): the agent CLIs of the hosts (L24b §5.31).
  const machines = hostMachines(k, { hosts: hostLinks, runs: hostRuns, terminals: tabsOfHosts });
  const cli = buildRuntimes(k, {
    ...{ machines, hosts: hostLinks, hostRuns },
    loginFound: (hostId) => void mirrored?.signedIn(hostId),
    inbox,
    code,
    m3,
    runs: engineRuns.runs,
    modelPolicy,
    usage,
    storage,
    providers,
    libraries,
    runner,
    signing,
    modes: chatModes,
    secrets,
  });
  cliLate.set(cli);
  connections.bind({ runner, inbox, engineRuns: engineRuns.runs });
  // M10 (A1): the way in for the devices of the user (L24).
  const remote = buildRemote(k, {
    secrets,
    settings,
    buildId: identity.buildId,
    participants: [],
    calls: callApprovals(k, m3.safety.approvals, m3.safety.limits),
    card: callCard(k, redactor),
    pushTransport: runner.guarded.push,
    killSwitch: m3.safety.killSwitch,
    // M10 (C4): the room of a host, or the rooms of the hosts of this desktop (L24b §5.18.1).
    ...{ room: alone?.room, rooms: autonomyLate.value?.rooms.bridge },
  });
  remoteLate.set(remote);
  deviceCalls.connect();
  // M8 (L22): what the bar shows of the machine, the sources and the worktree on screen.
  const statusParts = buildStatusParts(k, {
    processes: m3.procs.processes,
    terminals: code.terminals,
    ports: code.status,
    code: createFocusedCode(k, code),
    providers,
    hosts: hostLinks,
    standing: autonomyLate.value?.module.standing,
    remote,
    sync: [
      catalogue.sync,
      code.forge.sync,
      libraries.resources.knowledge.sync,
      { kind: 'task-sync', runNow: (ids) => taskSyncLate.get().runNow(ids) },
      { kind: 'integration-events', runNow: (ids) => eventsLate.get().sync.runNow(ids) },
      ...(mirrored ? [mirrored.sync] : []),
    ],
  });
  // M3 step 10 (L): live facts, the status stream, `usage.today`; the activity consumer catches up.
  const live = buildLive(k, {
    terminals: code.status,
    visibleProject: code.visibleProject,
    parts: statusParts,
    agents,
    engineRuns: engineRunsLate,
    context,
    inbox,
    killSwitch: m3.safety.killSwitch,
    sandboxStatus: () => m3.procs.sandbox.status(),
    activity: runActivity,
    onDayChanged: k.config.safeMode
      ? () =>
          k.db.write((tx) =>
            k.feed.append(tx, [{ topic: 'usage', entityId: null, op: 'invalidate' }]),
          )
      : m3.safety.budgets.resume,
  });
  agentLiveLate.set(live.agentLive);
  live.start();
  // M3 step 10 (A, wave 2): the inbox producers and the needs-you projection (R106).
  // M7 (L25 §5.8): the producers ask what is on screen, and the badge counts what they keep.
  const notifications = buildNotifications(k, {
    inbox,
    needsYou: () => needsYou.count().count,
    escalation: { push: remote.remote.trust.push.push, waiting: () => needsYou.waiting() },
  });
  const needsYou = buildNeedsYou(k, {
    inbox,
    approvals: m3.safety.approvals,
    viewing: notifications.viewing,
    scopesOf: (principal) => remote.remote.devices.scopesOf(principal),
    heldPushes: heldPushes(k.db),
    deferredWrites: deferredWrites(k, redactor),
    hadStopped: autonomyLate.value?.module.standing.hadStopped,
    forgeLogin: (repoId) => code.forgeTarget(repoId)?.handle,
  });
  const reviewed = integrityNews(k, { integrity, view: secrets.rowMac.integrity.view, inbox });
  reviewed.follow();
  // M7 (L17): the board and its rules. They only move rows, so safe mode keeps them too.
  const tasks = buildTasks(k, {
    policy: m3.guardrails.policy,
    tools: m3.tools,
    conversations: engine.service,
    runs: engineRuns.runs,
    killSwitch: m3.safety.killSwitch,
    untrusted: content.untrusted,
    vault: secrets.vault,
    external: () => (taskSyncLate.isSet() ? taskSyncLate.get().facets : undefined),
    code: () => ({
      projects: code.projects,
      issues: code.forge.issues,
      resolve: code.nativeGit.resolve,
    }),
  });
  tasksLate.set(tasks);
  // M7 (E2, L18 §5.7): the events of connected apps, over the listener of the automations.
  const parts = { secrets, storage, connections, code };
  const eventParts = buildEventSources(k, parts);
  const taskSync = buildTaskSync(k, {
    tasks,
    events: eventParts,
    mcp: connections.knowledge.mcp,
    killSwitch: m3.safety.killSwitch,
    inbox,
  });
  taskSyncLate.set(taskSync);
  tasks.start();
  // --- M3 step 11 (V): L06 §6.1 boot recovery, before the RPC server accepts commands; the
  // scheduler now starts runs through the wrapper that finishes calls a dead Core left waiting. ---
  const recovery = buildRecovery(k, { engineRuns: engineRuns.runs, m3, runner });
  bootStorage(k, storage);
  const transfer = buildAgentTransfer(k, {
    agents,
    libraries,
    storage,
    runs: engineRuns.runs,
    taint: m3.guardrails.policy.taint,
    directory: providers.directory,
  });
  const outside = outsiders(signing, cliLate.get);
  const hosts = buildHosts(k, overrides.hosts ?? home?.owner);
  const automations = buildAutomations(k, {
    outsiders: outside,
    elsewhere: alone?.elsewhere ?? hosts?.elsewhere,
    engine: alone?.engine,
    events: eventParts.names,
    secrets,
    signing,
    storage,
    m3,
    roomOnHost: checkRooms(hostRunsLate.get),
    providers,
    inbox,
    viewing: notifications.viewing,
    conversations: engine.service,
    runs: engineRuns.runs,
    untrusted: content.untrusted,
    relayBase: remote.relay.base,
    bind: alone?.bind,
  });
  automationsLate.set(automations);
  remote.relay.take(automations.listener);
  const routines = registerRoutineTools(k, { tools: m3.tools, automations, tasks });
  // M7 (B3, L18 §5.14): WhatsApp reaches its bridge through the intake.
  const bridges = buildBridges(k, {
    signing,
    inbox,
    m3,
    content,
    connections,
    automations,
    runs: engineRuns.runs,
    outsiders: outside,
    voice: models.voice,
  });
  bridgesLate.set(bridges);
  const joined = { ...parts, links: taskSync, receivers: hosts?.receivers };
  const intake = buildEvents(k, joined, eventParts, automations, bridges.chats);
  eventsLate.set(intake);
  const { memory, skills } = libraries;
  hosts?.connect({
    ...{ automations, intake, tasks, routines, m3, memory, skills, runs: engineRuns.runs },
    ...{ knowledge: libraries.knowledge, policy: modelPolicy },
    ...{ lending: connections.carried.lending, servers: connections.carried.definitions },
  });
  const usageUpkeep = buildUsageUpkeep(k, { settings, providers });
  repairsLate.set(
    buildRepairs(k, {
      runs: engineRuns.runs.service,
      needsYou,
      usage: usageUpkeep.lifecycle,
      embeddings: libraries.embeddings,
      development: () =>
        tasks.development.services.rebuildDevelopment?.(
          {},
          { principal: 'system', clientId: 'repair' },
        ),
    }),
  );
  const reports = buildReports(k, {
    storage,
    providers,
    agents: agents.directory,
    budgets: m3.safety.budgets,
    upkeep: usageUpkeep,
  });
  function start() {
    browser.start();
    if (!overrides.recovery) {
      // Before the engine: it finds no run that waits for a session that is gone (L23 §6).
      computer.recover();
      cli.recover();
      recovery.recover(k.facts);
      channels.recover();
    }
    channels.start();
    if (!k.config.safeMode) {
      computer.start();
      desktop.start();
      cli.start();
      // The desktop fetches, cleans up and asks the forge for the projects of its hosts.
      if (!served) code.start();
      connections.start();
      transfer.start();
      libraries.start();
      engineRuns.runs.scheduler.start();
      hosts?.start();
      automations.start();
      intake.start();
      alone?.connect(automations, intake);
      bridges.start();
      taskSync.start();
      m3.safety.approvals.start();
      if (!served) catalogue.start();
      usageUpkeep.start();
      reports.start();
    }
    home?.start();
    hostLinks.start();
    hostRuns.start();
    mirrored?.start();
    if (home) {
      mirrored?.installs.start();
      autonomyLate.value?.start();
    }
    tabsOfHosts.start();
    remote.start();
    storage.start({ safeMode: k.config.safeMode });
    // A host asks no provider for its models: they come with each run.
    providers.start({ safeMode: k.config.safeMode || served !== undefined });
    notifications.start();
    perf.start();
    updates.start();
    return core;
  }

  const lifecycle = createLifecycle();
  const f = overrides.facades ?? {};
  const fakeHost = __KODA_TEST_HOOKS__ ? (ports.fakeModel ?? providerNet.scripted) : undefined;
  const diagnostics = buildDiagnostics(k, {
    ...{ perf, redactor, secrets, settings, storage },
    activeRuns: () => runActivity().runningRuns,
  });
  const updates = buildUpdates(k, runActivity);
  const permissions = buildPermissions(k, {
    desktop: ownScreen,
    notificationsBlocked: notifications.blocked,
  });
  const api = buildApi(k, {
    facades: {
      automations:
        f.automations ??
        bridgeServices(hostServices(k, eventServices(automations.service, intake), hosts), bridges),
      computer: f.computer ?? {
        ...browser.services,
        computer: { ...computerServices, ...computerTools.services },
      },
      hosts: f.hosts ?? {
        ...withMirrors(
          autonomyLate.value?.services(hostLinks.services) ?? hostLinks.services,
          mirrored,
          home,
          hosts,
        ),
        code: { cloneOnHost: code.projects.cloneOnHost },
      },
      remote: f.remote ?? remote.service,
      reports: f.reports ?? { ...reports.services, status: statusParts.services },
      code: f.code ?? code.service,
      runtimes: f.runtimes ?? cli.service,
      subscription: f.subscription ?? cli.subscription,
      mcp: f.mcp ?? connections.mcp,
      integrations: f.integrations ?? connections.integrations,
      secrets: f.secrets ?? onThisComputer(secrets.api),
      storage: f.storage ?? transfer.storage,
      agents:
        f.agents ??
        withAgentStats(k, agents.service, { board: tasks.board, runs: engineRuns.runs }),
      settings: f.settings ?? {
        ...settings,
        clearAvatar: content.uploads.clearAvatar,
        set: confirmsUinput(k, settings),
      },
      contextServices: {
        ...content.services,
        ...libraries.services,
        agents: transfer.agents,
        context: runner.compactions.service,
        ...f.contextServices,
      },
      // Archiving kills the sessions' background jobs (L08 §5.6, adv-m3 tools #14).
      conversations:
        f.conversations ??
        killJobsOnArchive(k, chatModes.conversations(engine.service), m3.tools.jobs),
      search: f.search ?? { search, inbox },
      catalogue: f.catalogue ?? catalogue.api,
      providers: f.providers ?? consentingProviders(k, signing, cli.providers),
      modelPolicy: f.modelPolicy ?? consentingPolicy(k, signing, modelPolicyFacade(modelPolicy)),
      context: f.context ?? context.facade,
      guardrails: f.guardrails ?? m3.guardrails.facade,
      sandbox: f.sandbox ?? m3.sandbox,
      safety: f.safety ?? m3.safety.facade,
      toolInputs: f.toolInputs ?? m3.toolInputs.facade,
      tools: f.tools ?? m3.tools.facade,
      sessions: f.sessions ?? chatModes.sessions(engineRuns.facade),
      integrity: f.integrity ?? reviewed.facade,
      live: f.live ?? live.facade,
      needsYou: f.needsYou ?? needsYou,
      work: f.work ?? withTaskSync(tasks.services, taskSync),
      team: f.team ?? {
        ...channels.services,
        notifications: notifications.service,
        search: searchServices(k.db, { search, needsYou }),
      },
      // M3 (N): `test.fakeModel.*` over the host's fake model (test builds only).
      recovery: f.recovery ?? recovery.facade,
      // R125: the host's fake model, else the Core's own scripted player (test builds only).
      fakeModel: f.fakeModel ?? (fakeHost ? fakeModelFacade(k.feed, fakeHost) : undefined),
      links: f.links ?? {
        async preview(input, signal) {
          const page = await runner.previews.requested(input, signal);
          return { value: redactor.redactValue(page), changeSeq: k.feed.head() };
        },
      },
      media: f.media ?? mediaFacade(k, runner.media, redactor),
      release: f.release ?? { ...diagnostics.services, updates: updates.services },
      permissions: f.permissions ?? permissions.services,
    },
    activity: runActivity,
    settings,
    guards: {
      scopes: remote.remote.devices,
      ...(alone ? { room: roomAccess } : {}),
      devices: remote.remote.trust.calls.api,
      accessLoader: accessLoaders({
        ...accessRows(connections.policy),
        'tasks.resolveConflict': (_path, input) => Promise.resolve(taskSync.accessRow(input)),
        'hosts.forwards.open': (_path, input) => Promise.resolve(hostLinks.forwardAccess(input)),
        'automations.setEnabled': (_path, input) =>
          Promise.resolve(automations.accessRow(idOf(input) ?? '')),
        'agents.update': (path, input) => agents.accessLoader.load(path, input),
        'conversations.update': (_path, input) => {
          const id = idOf(input);
          return Promise.resolve(id === undefined ? undefined : engine.service.updateAccessRow(id));
        },
        // M2 step 7: model-policy's `DefaultsAccessRow` (L04 §3, §5.9).
        'providers.setDefault': (_path, input) =>
          Promise.resolve(modelPolicy.accessLoader.load(input)),
        // M3: who may answer an approval (L09 §5.8, `answerable_by`).
        'approvals.answer': (_path, input) => Promise.resolve(approvalRow(m3, input)),
        'approvals.retry': (_path, input) => Promise.resolve(approvalRow(m3, input)),
        'approvals.continueWithout': (_path, input) => Promise.resolve(approvalRow(m3, input)),
        // M3 (L06 AC 31): the connection of the model in force; a crossing switch is refused.
        'conversations.switchModel': (_path, input) => {
          const id = idOf(input);
          return Promise.resolve(id === undefined ? undefined : switchModelAccessRow(k, id));
        },
      }),
      disk: storage.diskGuard,
      damaged: storage.damaged,
      ...(perf.timed ? { timed: perf.timed } : {}),
    },
    lifecycle,
    ...identity,
  });
  capabilities = api.capabilities;

  // M10 (C1): what only the Core of a host has (L24b §5.14).
  const hostSide = buildHostSide(k, {
    killSwitch: m3.safety.killSwitch,
    recovery: recovery.facade,
    system: { version: () => api.system.version(), metrics: () => api.system.metrics() },
    running: () => runActivity().runningRuns,
    offline: offlineRuns(k, {
      ...{ engine: engineRuns.runs, approvals: m3.safety.approvals, jobs: m3.tools.jobs },
    }),
    ...(overrides.speaks ? { speaks: overrides.speaks } : {}),
    ...(runsOfDesktop
      ? {
          services: {
            ...{ ...runsOfDesktop.services, ...asks?.home.services },
            ...(ofHost && { computer: ofHost.screen(computerTools.view, computer.sessions) }),
          },
        }
      : {}),
    ...(asks ? { home: asks.home } : {}),
    logins: endedLogins(k, cli.installs),
    alone,
  });
  if (hostSide) served?.linkedBy(hostSide);
  if (hostSide) ofHost?.sentBy(hostSide.arrived);
  /** Runs, and every program they started here. A quit does it, and so does "Delete everything". */
  async function endWork(budgetMs: number) {
    await Promise.all([intake.stop(), taskSync.stop(), automations.close(), bridges.close()]);
    await recovery.drain(budgetMs);
    computerTools.close();
    await computer.close();
    await closeScreens();
    await m3.tools.jobs.drain(JOBS_DRAIN_MS);
    await browser.close();
    await cli.close();
    await code.terminals.close();
  }
  endWorkLate.set(endWork);
  const { core, abandon } = buildCoreObject(k, {
    ...api,
    hostSide,
    lifecycle,
    info: identity.info,
    hello: identity.hello,
    crashed: diagnostics.crashed,
    hostMessage: (message) =>
      m3.hostMessage(message) ||
      notifications.handle(message) ||
      diagnostics.hostMessage(message) ||
      updates.hostMessage(message) ||
      permissions.hostMessage(message),
    clientChanged(change, client) {
      content.host.recordClient(change, client);
      if (change === 'disconnected') notifications.release(client.clientId);
      if (change === 'disconnected')
        inBackground(logger, 'sign-ins of a client', () =>
          connections.cancelClient(client.clientId),
        );
    },
    hostCall: (method, params) =>
      method === 'media.fetchImage'
        ? mediaHostCall(runner.media, method, params)
        : method === 'computer.stopped'
          ? Promise.all([computer.stopped(params), there?.stopAll() ?? 0]).then(
              ([here, others]) => ({ stopped: here.stopped + others }),
            )
          : content.host.call(method, params),
    // L01 §5.5 drain (V): runs in flight are interrupted (row 32) and checkpointed in the budget.
    async drainWork(budgetMs) {
      hostSide?.stop();
      runsOfDesktop?.stop();
      alone?.stop();
      hosts?.stop();
      await remote.stop();
      home?.stop();
      mirrored?.stop();
      hostRuns.stop();
      tabsOfHosts.stop();
      await Promise.all([endWork(budgetMs), storage.stop()]);
      await code.close();
      // What Koda started on a host ends over this link.
      hostLinks.stop();
      await connections.close();
      await transfer.close();
      await libraries.close();
      await content.close();
      await k.readers.close();
    },
    // Stops the scheduler, the catalogue timer, the M3 areas, provider-net's pooled sockets, then
    // the data key from memory and the Secure Form sweep (L03 §4.1). A Core abandoned like a
    // killed process writes nothing more (crash tests).
    closeModules: (mode) => {
      updates.stop();
      perf.stop();
      hostSide?.stop();
      runsOfDesktop?.stop();
      alone?.stop();
      hosts?.stop();
      home?.stop();
      mirrored?.stop();
      hostRuns.stop();
      tabsOfHosts.stop();
      hostLinks.stop();
      remote.close();
      inBackground(logger, 'the end of a module', () => intake.stop());
      inBackground(logger, 'the end of a module', () => bridges.close());
      inBackground(logger, 'the end of a module', () => taskSync.stop());
      inBackground(logger, 'the end of a module', () => automations.close());
      engineRuns.runs.scheduler.stop();
      channels.stop();
      live.stop();
      recovery.close();
      computerTools.close();
      inBackground(logger, 'the end of a module', () => computer.close(mode));
      inBackground(logger, 'the end of a module', () => closeScreens());
      inBackground(logger, 'the end of a module', () => browser.close());
      inBackground(logger, 'the end of a module', () => cli.close());
      inBackground(logger, 'the end of a module', () => code.close());
      inBackground(logger, 'the end of a module', () => connections.close());
      // L06 row 32: in-flight calls are cut and `running` runs become `interrupted`.
      if (mode === 'close') inBackground(logger, 'the end of the runs', () => runner.quit());
      runner.close();
      inBackground(logger, 'the end of a module', () => transfer.close());
      inBackground(logger, 'the end of a module', () => libraries.close());
      inBackground(logger, 'the end of a module', () => content.close());
      inBackground(logger, 'the end of a module', () => k.readers.close());
      catalogue.stop();
      killKeys?.release();
      m3.close();
      providerNet.close();
      secrets.close();
    },
  });
  remote.connect(core);
  abandonHooks.set(core, abandon);
  vaults.set(core, secrets.vault);
  computers.set(core, computer);
  coreLinks.set(core, hostLinks.cores);
  if (autonomyLate.value) autonomies.set(core, autonomyLate.value);
  if (asks) homes.set(core, asks);
  return {
    start,
    async recover() {
      await content.recover();
      await libraries.recover();
    },
    afterReady: () => content.watch(),
    async abort() {
      updates.stop();
      perf.stop();
      hostSide?.stop();
      hosts?.stop();
      home?.stop();
      mirrored?.stop();
      hostRuns.stop();
      tabsOfHosts.stop();
      hostLinks.stop();
      await remote.stop();
      await Promise.all([intake.stop(), taskSync.stop(), automations.close(), bridges.close()]);
      computerTools.close();
      await computer.close();
      await closeScreens();
      await browser.close();
      await cli.close();
      await code.close();
      await connections.close();
      await transfer.close();
      await libraries.close();
      await content.close();
      await k.readers.close();
      abandon();
    },
  };
}
