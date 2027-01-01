import type { ChangeFeed, Db, EventStore } from '../db';
import type { Clock, DomainBus, IdGenerator, Logger } from '../kernel';
import { createPlanSource } from './plan-source';
import { createUsageChips } from './usage-chips';
import { cliUsage, type CliWindows } from './usage-windows';
import { attachCli } from './cli';
import { createCooldowns } from './cooldowns';
import { recordAuthFailure } from './connection-test';
import { startBackground } from './background';
import type { BootState, ProvidersContext } from './context';
import { createDirectory, createSelection } from './directory';
import { createFacade, type ProvidersModuleFacade } from './facade';
import { providersImportSanitizer } from './import-sanitizer';
import { createModelTargets } from './model-targets';
import type { ModelTargets } from '../provider-net';
import type {
  CliAccess,
  AgentModelRefs,
  CatalogueLookup,
  CredentialSelection,
  DefaultsHooks,
  PriceLookup,
  ProviderDirectory,
  ProviderNet,
  ProviderSecrets,
  ProviderSettings,
  PullJobs,
  SecretInfo,
} from './ports';
import { bindLegacyKeys } from './key-binding';
import { registerPullJob } from './pull';
import { createStore } from './store';

export interface ProvidersDeps {
  db: Db;
  feed: ChangeFeed;
  events: EventStore;
  bus: DomainBus;
  clock: Clock;
  ids: IdGenerator;
  logger: Logger;
  secrets: ProviderSecrets;
  secretInfo: SecretInfo;
  net: ProviderNet;
  catalogue: CatalogueLookup;
  prices: PriceLookup;
  agents: AgentModelRefs;
  defaults: DefaultsHooks;
  jobs: PullJobs;
  settings: ProviderSettings;
  /**
   * L03 §5.14 (R102, adv-m3 tools #2): true when the stored `rotate_on_limit` consent of the
   * credential verifies now. Absent (tests without a row MAC): the stored value is used.
   */
  rotationConsent?: (credentialId: string) => boolean;
  removeConsents?: NonNullable<ProvidersContext['removeConsents']>;
}

export interface Providers {
  facade: ProvidersModuleFacade;
  attachCli(cli: CliAccess): ReturnType<typeof attachCli>;
  directory: ProviderDirectory;
  /** Plans, windows and past peaks for L21. */
  plans: ReturnType<typeof createPlanSource>;
  /** The limits in the status bar (L22 §5.5). */
  chips: ReturnType<typeof createUsageChips>;
  selection: CredentialSelection;
  /** provider-net's `ModelTargets`: a model id → its row, connection and selected credential. */
  targets: ModelTargets;
  cooldowns: ReturnType<typeof createCooldowns>;
  cliUsage(credentialId: string, windows: CliWindows): void;
  recordAuthFailure(credentialId: string): void;
  onUserTestPassed(listener: (credentialId: string) => void): () => void;
  /** Hosts of user-configured base URLs, for provider-net's egress allow-list (§4.1 rule 4). */
  userBaseUrls(): string[];
  importSanitizer: typeof providersImportSanitizer;
  /** Boot work and timers (seed, discovery, polls); `safeMode` keeps only the vault hook. */
  start(options: { safeMode: boolean }): void;
  stop(): void;
  /**
   * Cancels a queued or running model pull (L04 §5.7 "cancellable"); `false` when `jobId` is not
   * a live pull. `providers.cancelPull` exposes it.
   */
  cancelPull(jobId: string): boolean;
  /** Resolves when the background work started so far has finished (tests, drain). */
  settled(): Promise<void>;
  /** The OpenRouter poll body, run now (tests). */
  pollUsage(): Promise<void>;
}

/** Builds `core/providers` (L04, package B of M2). */
export function createProviders(deps: ProvidersDeps): Providers {
  const tested = new Set<(id: string) => void>();
  const running = new Set<Promise<unknown>>();
  const boot: BootState = { okThisBoot: new Set(), okForms: new Set(), localAnswered: new Map() };
  const ctx: ProvidersContext = {
    ...deps,
    logger: deps.logger.child({ module: 'providers' }),
    store: createStore(deps.db),
    boot,
    userTestPassed(id) {
      for (const listener of tested) listener(id);
    },
    background(task) {
      const p = Promise.resolve()
        .then(task)
        .catch((error: unknown) => ctx.logger.warn('provider background work failed', { error }));
      running.add(p);
      void p.finally(() => running.delete(p));
    },
  };
  const pulls = registerPullJob(ctx);
  const selection = createSelection(ctx);
  let background: ReturnType<typeof startBackground> | undefined;
  const facade = createFacade(ctx, pulls);
  return {
    facade,
    attachCli: (cli) => attachCli(ctx, facade, cli),
    directory: createDirectory(ctx),
    plans: createPlanSource(ctx),
    chips: createUsageChips(ctx),
    selection,
    targets: createModelTargets(ctx, selection),
    cooldowns: createCooldowns(ctx),
    cliUsage: (id, windows) => cliUsage(ctx, id, windows),
    recordAuthFailure: (id) => recordAuthFailure(ctx, id),
    onUserTestPassed(listener) {
      tested.add(listener);
      return () => tested.delete(listener);
    },
    userBaseUrls: () =>
      ctx.store.connections().flatMap((c) => (c.base_url === null ? [] : [c.base_url])),
    importSanitizer: providersImportSanitizer,
    start(options) {
      if (background) return;
      try {
        bindLegacyKeys(ctx);
      } catch (error) {
        ctx.logger.error('provider key binding failed', { error });
      }
      background = startBackground(ctx, options);
    },
    stop() {
      background?.stop();
      pulls.abortAll();
    },
    cancelPull: (jobId) => pulls.cancel(jobId),
    async settled() {
      while (running.size > 0) await Promise.all([...running]);
    },
    pollUsage: () => background?.pollOpenRouter() ?? Promise.resolve(),
  };
}
