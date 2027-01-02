import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import type { IntegrationsService, McpService } from '@koda/contracts/rpc/connection-service';
import {
  accountBinding,
  createApiProbe,
  createIntegrationAccounts,
  createIntegrationCatalogue,
  createIntegrationHosts,
  createIntegrationPolicy,
  createNativeConnectors,
  createPostgres,
  READY_CONNECTORS,
  readClients,
  suppliedSecret,
  type IntegrationHostLink,
} from '../../integrations';
import {
  createMcpFrames,
  createMcpLauncher,
  createMcpTools,
  type McpOperation,
  type LaunchManager,
} from '../../mcp';
import type { WriteTx } from '../../db';
import type { Secrets } from '../../secrets';
import type { Storage } from '../../storage';
import type { buildContent } from './content';
import type { CoveredSigning } from './covered';
import { late } from './late';
import type { M3Area } from './m3';
import { accountNotices } from './m5-account-notices';
import { createAccountWait } from './m5-account-wait';
import { buildMcpAuth } from './m5-auth';
import { createM5Bridge } from './m5-bridge';
import { eventProbe } from './m7-event-access';
import { mcpChecks } from './m5-checks';
import { buildForgeCli } from './m5-cli';
import { buildNativeAccess } from './m6-native-access';
import type { AccessDeps } from './m6-native-access-authority';
import { dynamicTools } from './m5-dispatch';
import { nativeInventory } from './m5-native';
import { hostMcp, type HostMcpDeps } from './m10-host-mcp';
import { kodaPorts } from './runner-web';
import { buildMcpPlatform } from './m5-platform';
import { replyFacts } from './m5-reply';
import { toolScope } from './m5-scope';
import { searchPeers } from './m5-search-peers';
import { serviceActions } from './m5-service-actions';
import { serviceCardBuilder } from './m5-service-cards';
import { accountServers } from './m5-servers';
import { createMcpSignIn, type McpSignInDeps } from './m5-sign-in';
import { bridgeToolAccess } from './m7-bridge-tools';
import { borrowedGrant } from './m7-borrowed-grant';
import { cryptoRandom } from './runner-tools';
import { vendorCalls, type VendorCallDeps } from './m7-vendor-writes';
import type { Kernel } from './types';

interface Deps {
  git: AccessDeps['git'];
  projects?(): readonly { id: string; path: string }[];
  /** The SSH hosts, which are built later. */
  hostMcp?(): HostMcpDeps;
  storage: Storage;
  content: ReturnType<typeof buildContent>;
  secrets: Secrets;
  signing: CoveredSigning;
  m3: M3Area;
  /** The vaults of the hosts that run on their own (L24b §5.33.3). */
  hostLink?: IntegrationHostLink;
  /** The event intake (L18 §5.7), which is built later. */
  events: Omit<VendorCallDeps, 'catalogue'> & {
    /** The last step of removing an account, in its transaction. */
    accountRemoving(tx: WriteTx, accountId: string): void;
  };
}
type Bound = Omit<McpSignInDeps, 'm3'>;
type Credentials = ReturnType<typeof createMcpSignIn>;
type Tools = ReturnType<typeof createMcpTools>;
type Accounts = ReturnType<typeof createIntegrationAccounts>;

export function buildConnections(
  k: Kernel,
  {
    storage,
    content,
    secrets,
    signing,
    m3,
    projects,
    git,
    events,
    hostMcp: onHosts,
    hostLink,
  }: Deps,
) {
  const launcher = late<LaunchManager>('mcp-launcher');
  const accounts = late<Accounts>('accounts');
  const tools = late<Tools>('mcp-tools');
  const frames = late<ReturnType<typeof createMcpFrames>>('mcp-frames');
  const sign = late<Credentials>('mcp-sign-in');
  const wait = late<ReturnType<typeof createAccountWait>>('account-wait');
  const active = late<Bound>('mcp-runner');
  const cli = buildForgeCli(k, m3.procs);
  const clients = readClients(join(k.config.dataDir, 'oauth-clients.json'), (error) =>
    k.logger.warn('integrations.clients_ignored', { code: error.code }),
  );
  const catalogue = createIntegrationCatalogue({
    delivery: 'm6',
    ready: READY_CONNECTORS,
    clients,
    cliAvailable: cli.cliAvailable,
  });
  const authorization = buildMcpAuth(k, {
    secrets,
    suppliedSecret: (clientId) => suppliedSecret(clients, clientId),
    catalogue,
    launcher: launcher.get,
    accountDraft: (input, caller) => accounts.get().accountDraft(input, caller),
    signIn: (target, caller) => sign.get().signIn(target, caller),
  });
  const { auth, transport } = authorization;
  const nativeDeps = {
    scopedPush: true,
    catalogue,
    transport,
    clock: k.clock,
    cliToken: cli.cliToken,
  };
  const native = createNativeConnectors(nativeDeps);
  const view = (id: string) => accounts.get().view(id);
  const policy = createIntegrationPolicy({
    ...k,
    catalogue,
    view,
    bus: k.domainBus,
    signing,
    untrusted: content.untrusted,
    secrets: secrets.store,
    probeApi: eventProbe(
      k,
      secrets,
      transport,
      createApiProbe({ db: k.db, catalogue, secrets, transport, native }),
    ),
  });
  const hosts = createIntegrationHosts({
    ...{ ...k, catalogue, view, secrets, random: randomBytes },
    headers: auth.headers,
    context: (id, signal) => accounts.get().nativeContext(id, signal),
    ...(hostLink ? { link: hostLink } : {}),
    // No vendor has a reviewed way to end one grant yet, so only a test brings one (R1030).
    ...(k.overrides.connections?.hostAuthorization
      ? { authorization: k.overrides.connections.hostAuthorization }
      : {}),
  });
  const postgres = createPostgres({ clock: k.clock, kodaPorts });
  const inventory = nativeInventory({ db: k.db, catalogue, native, postgres });
  const checks = mcpChecks(k, () => ({ ...k, ...knowledge, secrets }), policy, tools.get);
  const challenged = new WeakSet<McpOperation>();
  const client = createMcpTools({
    ...k,
    signing,
    policy: policy.classify,
    nativeIndex: inventory.index,
    launcher: launcher.get,
    redactor: secrets.redactor,
    uploads: content.uploads,
    version: k.opened.appVersion,
    transport,
    headers: auth.headers,
    refresh: auth.refresh,
    checkChallenge: auth.checkChallenge,
    ...checks,
    inbox: {
      add: (...a) => active.get().inbox.add(...a),
      resolve: (...a) => active.get().inbox.resolve(...a),
    },
    withActivity: (input, run, success) => accounts.get().withActivity(input, run, success),
    authorize: (operation, target, signal) => {
      challenged.add(operation);
      return sign.get().authorize(operation, target, signal);
    },
    waitedMs: m3.safety.limits.loop.waitedMs,
    elicit: (...a) => frames.get().elicit(...a),
    respondElicitation: (...a) => frames.get().respondElicitation(...a),
    appAvailable: (...a) => frames.get().appAvailable(...a),
    appToolCall: (...a) => frames.get().appToolCall(...a),
    invalidateFrames: (id) => frames.get().invalidate(id),
  });
  tools.set(client);
  const servers = createMcpLauncher({
    ...k,
    signing,
    ...buildMcpPlatform(k, m3.procs, storage.blobs, projects),
    secrets: secrets.store,
    forms: secrets.api,
    redactor: secrets.redactor,
    random: cryptoRandom,
    transport,
    authorization: auth,
    dialer: client.dialer,
    listDraftTools: client.listDraftTools,
    onReady: client.onReady,
    onInvalidate: client.onInvalidate,
    ...(onHosts ? { host: hostMcp(k, onHosts, { transport, redactor: secrets.redactor }) } : {}),
    accountBinding: async (id, signal) =>
      accountBinding({ catalogue, policy }, await accounts.get().nativeContext(id, signal)),
  });
  launcher.set(servers);
  const manager = createIntegrationAccounts({
    ...k,
    catalogue,
    secrets,
    auth,
    net: transport,
    policy,
    native,
    postgres,
    signing,
    cliToken: cli.cliToken,
    clipboard: async (shape) =>
      (await k.ports.hostBridge?.call('os.clipboardMatch', { shape }))?.text ?? null,
    blobs: storage.blobs,
    media: { fetchImage: (...a) => active.get().runner.media.fetchImage(...a) },
    mcp: accountServers({ catalogue, policy, launcher: servers, tools: client }),
    notify: accountNotices(k, () => active.get().inbox),
    revokeHost: hosts.revokeHost,
    owedHostGrants: hosts.owed,
    onAccountRemoving(tx, accountId) {
      servers.removeAccount(tx, accountId);
      events.accountRemoving(tx, accountId);
      hosts.accountRemoving(tx, accountId);
    },
    reindex: (id) => client.reindex({ origin: 'integration', ref: id }),
  });
  accounts.set(manager);
  const knowledge = { accounts: manager, native, policy, catalogue, mcp: client, transport };
  const ofHost = k.db.conn
    .prepare('select 1 from sessions where id = ? and mirror_of is not null')
    .pluck();
  const definitions = {
    native: inventory,
    policy,
    approved: client.approved,
    scope: toolScope(k.db, m3.guardrails.runs),
    // What a host asks for counts as tainted, whatever the host says it has read (L24b §5.19).
    tainted: (sessionId: string) =>
      m3.guardrails.policy.taint.state(sessionId) === 'tainted' || ofHost.get(sessionId) === 1,
    untrusted: content.untrusted,
    borrowed: borrowedGrant(k.db, policy),
    reply: replyFacts.bind(null, k),
  };
  const actions = serviceActions(k, {
    m3,
    definitions,
    policy,
    accounts: manager,
    native,
    tools: client,
    writer: () => active.get().engineRuns.writer,
  });
  const { dynamic, dispatch } = dynamicTools({
    shown: serviceCardBuilder(k, {
      blobs: storage.blobs,
      media: content.resources.media,
      guarded: () => active.get().runner.guarded,
      redact: (value) => secrets.redactor.redactValue(value),
      runnable: actions.runnable,
    }),
    access: buildNativeAccess(k, { m3, storage, secrets, active: active.get, git }),
    bridges: bridgeToolAccess(k, { m3, content, secrets }),
    m3,
    accounts: manager,
    native,
    postgres,
    tools: client,
    frames: frames.get,
    definitions,
    vendorCalls: vendorCalls({ ...events, catalogue }),
    ...(secrets.held ? {} : { wait: wait.get }),
    challenged,
  });
  const connectedSearch = searchPeers(m3, definitions, dispatch);
  const mcp: McpService = { ...servers, ...auth, ...client.service };
  const integrations: IntegrationsService = { ...manager, ...policy, ...hosts, act: actions.act };
  let bridge: ReturnType<typeof createM5Bridge> | undefined;
  let off: (() => void) | undefined;
  function bind(bound: Bound) {
    active.set(bound);
    const deps = { m3, ...bound };
    sign.set(createMcpSignIn(k, deps));
    wait.set(createAccountWait(k, { ...deps, policy }));
    bridge = createM5Bridge(k, {
      ...deps,
      checkServer: checks.checkServer,
      resolveTool: checks.resolveTool,
      dynamic,
    });
    frames.set(
      createMcpFrames({
        ...k,
        ...bridge,
        blobs: storage.blobs,
        readBlob: content.readBlob,
        enabled: () => k.settings.get('labs.mcpApps') === true,
        open: (url) => secrets.openExternal(url, 'server'),
      }),
    );
    off = m3.safety.killSwitch.subscribe((engaged) => {
      if (engaged) void servers.stopAll().catch(() => k.logger.warn('MCP stop failed', {}));
    });
  }
  async function cancelClient(clientId: string) {
    client.cancelClient(clientId);
    hosts.cancelClient(clientId);
    await Promise.allSettled([auth.cancelClient(clientId), manager.cancelClient(clientId)]);
  }
  async function shutdown() {
    off?.();
    sign.get().close();
    wait.get().close();
    const pending = bridge?.close();
    frames.get().close();
    client.close();
    native.close();
    const results = await Promise.allSettled([
      pending,
      manager.close(),
      servers.close(),
      cli.close(),
      authorization.close(),
    ]);
    if (results.some((x) => x.status === 'rejected')) k.logger.warn('MCP shutdown failed', {});
  }
  let stopping: Promise<void> | undefined;
  return {
    bind,
    accountWait: wait.get,
    cliToken: cli.cliToken,
    mcp,
    integrations,
    hostGrants: hosts,
    policy,
    knowledge,
    nativeDeps,
    dynamic,
    connectedSearch,
    /** What a run takes to a host, and what a host makes of it (L24b §5.20). */
    catalogue,
    carried: { definitions, catalogue, inventory, lending: hosts.lending, launcher: servers },
    removeAgentServers: servers.removeAgentServers,
    frames,
    storage: {
      stopMcp: servers.stopAll,
      mcpRevokeAll: auth.revokeAll,
      integrationsRevokeAll: manager.revokeAll,
    },
    cancelClient,
    start() {
      sign.get().recover();
      // A host has no account of its own. Its desktop looks after the ones that it was lent.
      if (!secrets.held) manager.startHealth({ safeMode: k.config.safeMode, vault: secrets.vault });
    },
    close: () =>
      (stopping ??= shutdown().catch(() => k.logger.warn('MCP transport shutdown failed', {}))),
  };
}
