import type { Clock, IdGenerator, Logger } from '../kernel';
import type { SecretRedactor, SecretStore } from '../secrets';
import { createEgress, systemResolver, type HostResolver } from './egress';
import { createFunnel, type DesktopServer } from './funnel';
import { createConcurrencyLimiter } from './limiter';
import { createListing } from './listing';
import { createLocal } from './local';
import { createOneShot, runOneShot, type OneShotDeps } from './one-shot';
import type {
  EffortMapper,
  ModelTargets,
  ProviderNet,
  UsageRecorder,
  UserEndpointHosts,
} from './ports';
import { createProbe } from './probe';
import { createRemote } from './remote';
import type { ScriptedModels } from './scripted/registry';
import { createModelMedia } from './model-media';
export {
  listenLoopback,
  type ListenLoopback,
  type LoopbackRequest,
  type LoopbackResponse,
  type LoopbackServer,
} from './loopback-http';
export { embeddingText, supportsModelMedia } from './model-media';
import { createSdkFactory, type TestModelFactory } from './sdk';
import { endpointOf } from './targets';
import { createTransport, type ProxyConfig } from './transport';
import { checkBaseUrl } from './url-policy';

/**
 * `core/provider-net` (M2 breakdown §3 D): the only Core code that opens sockets or imports the AI
 * SDK. Every request goes through the funnel (allow-list, pinned DNS, same-origin redirects,
 * timeouts, caps, the key injected at send time for its own origin only).
 */

export interface ProviderNetDeps {
  clock: Clock;
  ids: IdGenerator;
  /** Resolves `secret://` refs at send time (L03 §5.4); provider-net never keeps a key. */
  secrets: Pick<SecretStore, 'resolve'>;
  redactor: Pick<SecretRedactor, 'redact'>;
  /** Package F (late-bound in compose). */
  usage: UsageRecorder;
  logger?: Pick<Logger, 'error'> | undefined;
  /** Package A (late-bound in compose). */
  effort: EffortMapper;
  /** Package B (late-bound in compose). */
  targets: ModelTargets;
  pin?: OneShotDeps['pin'];
  /** Package B: hosts of stored user base URLs (the egress allow-list's user part). */
  userHosts: UserEndpointHosts;
  /** `HTTPS_PROXY` / `NO_PROXY` as the Core's environment gives them. */
  proxy?: ProxyConfig | undefined;
  /** Only on the Core of a host (L24b §5.15). */
  desktopServer?: DesktopServer | undefined;
  /** DNS; tests inject one. Default: the system resolver. */
  resolver?: HostResolver | undefined;
  /** `KODA_TEST_PROVIDER_BASE`: honoured only in test builds (`__KODA_TEST_HOOKS__`). */
  testBase?: string | undefined;
  /** Test builds only: the `fake` brand's model (`FakeLanguageModel`, L28 §5.2). */
  testModels?: TestModelFactory | undefined;
  /**
   * Test builds only (R125): scripts loaded by `test.fakeModel.load`; a connection with a script
   * is answered by the Core's scripted player instead of its vendor.
   */
  scripted?: ScriptedModels | undefined;
}

function testBaseOf(raw: string | undefined): string | undefined {
  if (!__KODA_TEST_HOOKS__ || raw === undefined || raw === '') return undefined;
  return checkBaseUrl(raw, { hasKey: false }).url;
}

export function createProviderNet(deps: ProviderNetDeps): ProviderNet {
  const testBase = testBaseOf(deps.testBase);
  const egress = createEgress({
    resolver: deps.resolver ?? systemResolver,
    userHosts: deps.userHosts,
    testBaseHost: testBase === undefined ? undefined : new URL(testBase).hostname,
  });
  const transport = createTransport(deps.proxy ?? {});
  const funnel = createFunnel({
    ...{ egress, transport, secrets: deps.secrets, clock: deps.clock },
    desktopServer: deps.desktopServer,
  });
  const json = { funnel, redactor: deps.redactor, clock: deps.clock };
  const limiter = createConcurrencyLimiter(deps.clock);
  const languageModel = createSdkFactory({
    funnel,
    limiter,
    testBase,
    testModels: __KODA_TEST_HOOKS__ ? deps.testModels : undefined,
    scripted: __KODA_TEST_HOOKS__ ? deps.scripted : undefined,
  });
  const oneShotDeps: OneShotDeps = {
    languageModel,
    targets: deps.targets,
    pin: deps.pin,
    effort: deps.effort,
    usage: deps.usage,
    logger: deps.logger,
    clock: deps.clock,
    ids: deps.ids,
    redactor: deps.redactor,
  };
  const listing = createListing({ ...json, testBase });
  const probe = createProbe({
    ...json,
    testBase,
    listing,
    oneToken: async (target, timeoutMs) => {
      // The test timeout covers the whole generation (§5.5); the reason makes it a timeout.
      const cut = new AbortController();
      const cancel = deps.clock.setTimer(timeoutMs, () =>
        cut.abort(new DOMException('connection test timed out', 'TimeoutError')),
      );
      try {
        return await runOneShot(oneShotDeps, target, {
          modelId: target.modelId,
          purpose: 'connection-test',
          prompt: 'ping',
          maxOutputTokens: 1,
          signal: cut.signal,
        });
      } finally {
        cancel();
      }
    },
  });
  const local = createLocal({ ...json, testBase, listing });
  const remote = createRemote({ ...json, testBase });

  return {
    probe,
    listModels: async (connection, credential) =>
      (await listing.list(connection, credential)).models,
    discoverLocal: local.discoverLocal,
    pull: local.pull,
    openRouterKey: remote.openRouterKey,
    fetchCatalogue: remote.fetchCatalogue,
    languageModel,
    oneShot: createOneShot(oneShotDeps),
    media: createModelMedia(oneShotDeps, { funnel, limiter, testBase }),
    keyOrigin: (connection) => endpointOf(connection, null, testBase).origin,
    checkBaseUrl,
    close: () => transport.close(),
  };
}

export { checkBaseUrl, type CheckedBaseUrl } from './url-policy';
export {
  RETRY_LIMITS,
  backoffDelay,
  createRunRetry,
  type RunRetry,
  decideRetry,
  isRetryable,
  withRetry,
  type RetryDecision,
  type RetryOptions,
  type RetryOutcome,
} from './retry';
export type { ProviderFailure } from './error-map';
export { createConcurrencyLimiter, AIMD, type ConcurrencyLimiter, type Slot } from './limiter';
export type { HostResolver } from './egress';
export type { DesktopServer } from './funnel';
export { secureSocket, type ProxyConfig, type ServerWay } from './transport';
export type { TestModelFactory } from './sdk';
export {
  SCRIPTED_MODEL_SENTINEL,
  createScriptedModels,
  type ScriptedModels,
} from './scripted/registry';
export * from './guarded';
export type * from './connection-transport';
export { markUnsent, neverSent } from './connection-transport';
export type * from './ports';
export { publicSearchUrl, type ConnectedOffer } from './native-search';
export type { NativeSearch, SearchReceipt, SearchRequest } from './native-search';
export {
  createStepStream,
  type StepFinishReason,
  type StepProviderOptions,
  type StepStream,
  type StepStreamDeps,
  type StepStreamInput,
  type StepStreamPart,
  type StepTool,
} from './stream-step';
export {
  createConnectionTransport,
  createSocketTransport,
  listenOAuth,
  type ConnectionTransportDeps,
  type GuardedSocket,
  type SocketRequest,
  type SocketTransport,
} from './connections';

export { credentialChannel } from './credential-channel';
export { listenRuntimeBridge } from './runtime-bridge/listener';
export { sendRuntimeRequest, type BridgeEndpoint } from './runtime-bridge/client';
export * from './postgres';
