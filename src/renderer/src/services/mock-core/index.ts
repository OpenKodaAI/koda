import { codeHandlers } from './code';
import { connectionHandlers } from './connections';
import type { KodaClient } from '@koda/contracts/rpc';
import {
  Emitter,
  realTimers,
  type LinkEvent,
  type Timers,
  type Transport,
} from '../transport/types';
import { contextHandlers } from './context';
import { hostHandlers } from './hosts';
import { remoteHandlers } from './remote';
import { createMockClient } from './client';
import { watchAutomations } from './automations/watch';
import { MockFeed } from './feed';
import { agentCreateHandlers } from './handlers/agent-create';
import { agentHistoryHandlers } from './handlers/agent-history';
import { agentTemplateHandlers } from './handlers/agent-templates';
import { agentHandlers } from './handlers/agents';
import { fixtureHandlers } from './handlers/fixtures';
import { storageHandlers } from './handlers/storage';
import { appHandlers } from './handlers/app';
import { diagnosticsHandlers } from './handlers/diagnostics';
import { updateHandlers } from './handlers/updates';
import { automationHandlers } from './handlers/automations';
import { bridgeHandlers } from './handlers/bridge';
import { channelHandlers } from './handlers/channels';
import { browserHandlers, computerHandlers } from './handlers/computer';
import { permissionHandlers } from './handlers/permissions';
import { conversationHandlers } from './handlers/conversations';
import { eventSubscriptionHandlers } from './handlers/event-subscriptions';
import { reportHandlers } from './handlers/reports';
import { messageSearchHandlers } from './handlers/search-messages';
import { searchHandlers } from './handlers/search';
import { settingsHandlers } from './handlers/settings';
import { onboardingTeamHandlers } from './handlers/onboarding-team';
import { providerConnectionHandlers } from './handlers/providers';
import { providerModelHandlers } from './handlers/providers-models';
import { providerTestHandlers } from './handlers/providers-test';
import { secretHandlers } from './handlers/secrets';
import { secretRevealHandlers } from './handlers/secrets-reveal';
import { shortcutHandlers } from './handlers/shortcuts';
import { folderHandlers } from './handlers/folders';
import { importedReport, WIPED } from './import-report';
import { startVault, vaultHandlers } from './handlers/vault';
import {
  newIdentity,
  systemHandlers,
  type MockIdentity,
  MOCK_CORE_VERSION,
} from './handlers/system';
import { approvalHandlers } from './handlers/approvals';
import { mediaHandlers } from './handlers/media';
import { branchHandlers } from './handlers/branches';
import { budgetHandlers } from './handlers/budgets';
import { ruleHandlers } from './handlers/rules';
import { guardrailHandlers } from './handlers/guardrails';
import { inboxHandlers } from './handlers/inbox';
import { liveHandlers } from './handlers/live';
import { messageHandlers } from './handlers/messages';
import { routineHandlers } from './handlers/routines';
import { notificationHandlers } from './handlers/notifications';
import { runHandlers } from './handlers/runs';
import { transcriptHandlers } from './handlers/transcript';
import { sessionHandlers } from './handlers/sessions';
import { statusHandlers } from './handlers/status';
import { catalogueHandlers } from './handlers/catalogue';
import { toolHandlers } from './handlers/tools';
import { workerHandlers } from './handlers/workers';
import { usageHandlers } from './handlers/usage';
import type { MockHandlers } from './handlers/types';
import { fixtureId, MockKernel } from './kernel';
import { parseMockParams, type MockParams } from './params';
import { buildSeed } from './seed';
import { MockSimulator } from './simulator';
import { MockState } from './state';
import { watchTaskRuns } from './work/runs';
import { taskHandlers } from './work/tasks';
import { workflowHandlers } from './work/workflow';

export { MOCK_IMPLEMENTED, MOCK_PATHS, mockCapabilities, type MockPath } from './implemented';
export { fixtureId, mockUlid, MockKernel, type MockChange } from './kernel';
export { MOCK_FEED_LIMITS, type MockFeedFrame } from './feed';
export {
  MOCK_SETTING_DEFAULTS,
  MOCK_SETTINGS_ENV,
  MOCK_SETTINGS_REGISTRY_VERSION,
} from './settings-defaults';
export { parseMockParams, type MockParams } from './params';
export { MOCK_CORE_VERSION } from './handlers/system';
export { STATUS_COALESCE_MS as MOCK_STATUS_COALESCE_MS } from './handlers/status';

/**
 * Marker string of the mock Core. The bundle check (L30 §10 criterion 1) greps the desktop and PWA
 * bundles for it: finding it means the mock leaked out of the web build.
 */
export const KODA_MOCK_CORE_SENTINEL = 'KODA_MOCK_CORE_SENTINEL:7c1e0d3a';

/** Kept reachable so the bundler cannot drop the sentinel from a bundle that has the mock. */
export const mockCoreMarker = { sentinel: KODA_MOCK_CORE_SENTINEL } as const;

export interface MockCoreOptions {
  params?: URLSearchParams | MockParams;
  timers?: Timers;
  /** Distinguishes two mocks in one test (instanceId, dataEpoch). */
  instance?: number;
  onCall?: (path: string, input: unknown) => void;
}

export interface MockCore {
  client: KodaClient;
  connect(): KodaClient;
  kernel: MockKernel;
  state: MockState;
  feed: MockFeed;
  params: MockParams;
  identity: MockIdentity;
  /** The M3 simulator: sessions, scripted runs, approvals, live facts, status (L30 §5.2). */
  sim: MockSimulator;
  /** Stops the simulator's timers (tests; a page load simply ends). */
  dispose(): void;
  /** `KODA_MOCK_CORE_SENTINEL`: held by every mock Core, so a bundle with the mock has the string. */
  sentinel: string;
}

/** One in-memory Core implementing `MOCK_IMPLEMENTED` (L30 §5.2). */
export function createMockCore(options: MockCoreOptions = {}): MockCore {
  const params =
    options.params instanceof URLSearchParams
      ? parseMockParams(options.params)
      : (options.params ?? parseMockParams(new URLSearchParams()));
  const timers = options.timers ?? realTimers;
  const kernel = new MockKernel(timers, params.live);
  const state = new MockState(kernel, buildSeed(params.seed));
  // The demo team has a lead, so "let the lead decide" and its routing can be tried.
  const lead = fixtureId('agt', 'nova');
  if (state.agents.some((agent) => agent.id === lead))
    state.settings.set('workspace.leadAgentId', lead);
  if (params.theme) state.settings.set('theme', params.theme);
  if (params.locale) state.settings.set('locale', params.locale);
  if (params.vault) startVault(state, params.vault);
  if (params.imported) state.importReport = importedReport(state);
  if (params.wiped) state.audit('storage.wiped', null, null, { results: WIPED });
  if (params.update) state.updates.begin(params.update);
  state.safeMode = params.safeMode === true;
  if (__KODA_TEST_HOOKS__) state.skips = params.skips ?? null;
  const feed = new MockFeed(kernel);
  const identity = newIdentity(options.instance ?? 1);
  const sim = new MockSimulator({
    kernel,
    state,
    seed: params.seed,
    live: params.live,
    version: MOCK_CORE_VERSION,
    instance: options.instance ?? 1,
  });
  const stopAutomations = watchAutomations({ kernel, state, feed, sim });
  const handlers: MockHandlers = {
    ...systemHandlers(identity),
    ...settingsHandlers,
    ...shortcutHandlers,
    ...searchHandlers,
    ...vaultHandlers,
    ...folderHandlers,
    ...agentHandlers,
    ...agentCreateHandlers,
    ...agentHistoryHandlers,
    ...agentTemplateHandlers,
    ...appHandlers,
    ...diagnosticsHandlers,
    ...updateHandlers,
    ...storageHandlers,
    ...onboardingTeamHandlers,
    ...conversationHandlers,
    ...secretHandlers,
    ...secretRevealHandlers,
    ...providerConnectionHandlers,
    ...providerTestHandlers,
    ...providerModelHandlers,
    ...sessionHandlers,
    ...transcriptHandlers,
    ...messageHandlers,
    ...branchHandlers,
    ...runHandlers,
    ...toolHandlers,
    ...catalogueHandlers,
    ...approvalHandlers,
    ...mediaHandlers,
    ...guardrailHandlers,
    ...budgetHandlers,
    ...ruleHandlers,
    ...statusHandlers,
    ...liveHandlers,
    ...inboxHandlers,
    ...usageHandlers,
    ...reportHandlers,
    ...contextHandlers,
    ...connectionHandlers,
    ...codeHandlers,
    ...automationHandlers,
    ...routineHandlers,
    ...eventSubscriptionHandlers,
    ...bridgeHandlers,
    ...channelHandlers,
    ...workerHandlers,
    ...notificationHandlers,
    ...messageSearchHandlers,
    ...taskHandlers,
    ...workflowHandlers,
    ...computerHandlers,
    ...permissionHandlers,
    ...browserHandlers,
    ...hostHandlers,
    ...remoteHandlers,
    ...(__KODA_TEST_HOOKS__ ? fixtureHandlers : {}),
  };
  watchTaskRuns({ kernel, state, feed, sim, clientId: 'core' });
  let nextWindow = 0;
  const connect = () =>
    createMockClient({
      handlers,
      context: { kernel, state, feed, sim, clientId: 'window-' + ++nextWindow },
      timers,
      latencyMs: params.latencyMs,
      failPaths: params.failPaths,
      ...(options.onCall ? { onCall: options.onCall } : {}),
    });
  // The idle activity loop runs only under `?live=on` (L30 §5.2, AC 18).
  sim.start();
  return {
    client: connect(),
    connect,
    kernel,
    state,
    feed,
    params,
    identity,
    sim,
    dispose: () => {
      stopAutomations();
      state.connections.dispose();
      state.computer.dispose();
      feed.dispose();
      sim.dispose();
    },
    sentinel: mockCoreMarker.sentinel,
  };
}

/**
 * The web target's transport (L30 §5.1): always open, except under `?fail=core`, which keeps the
 * connection `reconnecting` for the banner e2e.
 */
export function createMockTransport(options: MockCoreOptions = {}): Transport & { core: MockCore } {
  const core = createMockCore(options);
  const events = new Emitter<LinkEvent>();
  const open = !core.params.failCore;
  // The idle loop rests while the window is hidden, as the renderer simulator did.
  const syncHidden = () => core.sim.setHidden(document.hidden);
  if (typeof document !== 'undefined') {
    syncHidden();
    document.addEventListener('visibilitychange', syncHidden);
  }
  return {
    kind: 'mock',
    client: core.client,
    core,
    onLink: (listener) => {
      const off = events.on(listener);
      // `?fail=core`: report the link as down, so the connection sits in `reconnecting`.
      if (!open) queueMicrotask(() => listener({ type: 'close' }));
      return off;
    },
    isOpen: () => open,
    reconnect: () => undefined,
    dispose: () => {
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', syncHidden);
      }
      core.dispose();
    },
  };
}
