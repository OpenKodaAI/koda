import type { AgentModelRefs } from '../../agents';
import type { CatalogueModule } from '../../catalogue';
import type { ModelPolicyModule } from '../../model-policy';
import type { ProviderNet } from '../../provider-net';
import {
  createProviders,
  providerNetOf,
  settingsOverRepo,
  type CatalogueLookup,
  type DefaultsHooks,
  type PriceLookup,
  type Providers,
  type PullJobs,
} from '../../providers';
import type { Secrets } from '../../secrets';
import type { Storage } from '../../storage';
import type { Late } from './late';
import type { Kernel } from './types';

/** `PullJobs` over storage's queue and runner (L04 §5.8: a pull is a job). */
function pullJobsOf(storage: Storage): PullJobs {
  return {
    enqueue: (input, tx) => storage.jobs.enqueue(input, tx),
    get: (id) => storage.jobs.get(id),
    snapshot: (id) => storage.jobs.snapshot(id),
    onChange: (listener) => storage.jobs.onChange(listener),
    register: (kind, handler) => storage.runner.register(kind, handler),
    poke: () => storage.runner.poke(),
    cancel: (id) => storage.jobs.cancel(id),
  };
}

/**
 * Providers' catalogue port over the catalogue module: the key of `provider/slug` (or an alias),
 * then its profile merged in L04 §5.3 order for the connection's brand (overrides included).
 */
export function catalogueLookupOf(
  catalogue: Pick<CatalogueModule, 'catalogue'> & {
    effort: Pick<CatalogueModule['effort'], 'stated'>;
  },
): CatalogueLookup {
  return {
    lookup(catalogueProvider, slug, brand) {
      const catalogueKey = catalogue.catalogue.lookup(catalogueProvider, slug);
      if (catalogueKey === undefined) return null;
      const merged = catalogue.catalogue.profile({ brand, catalogueKey, slug });
      const source = merged.profileSource === 'override' ? 'override' : 'catalogue';
      return { catalogueKey, profile: merged.profile, source };
    },
    stated: (input) => catalogue.effort.stated(input),
    onRefreshed: (fn) => catalogue.catalogue.onRefreshed(() => fn()),
  };
}

export function priceLookupOf(catalogue: Pick<CatalogueModule, 'priceRules'>): PriceLookup {
  return {
    current(catalogueKey) {
      const version = catalogue.priceRules.current(catalogueKey);
      return version ? { id: version.id, rule: version.rule } : null;
    },
  };
}

/** model-policy's hooks, built after providers (it reads providers' directory). */
function defaultsHooksOf(policy: Late<ModelPolicyModule>): DefaultsHooks {
  return {
    onConnectionRemoved: (tx, id, principal) =>
      policy.get().hooks.onConnectionRemoved(tx, id, principal),
    onFirstConnected: (tx, id, principal) => policy.get().hooks.onFirstConnected(tx, id, principal),
    onModelsUsable: (tx, id, principal) => policy.get().hooks.onModelsUsable(tx, id, principal),
    onModelsWithdrawn: (tx, ids, principal) =>
      policy.get().hooks.onModelsWithdrawn(tx, ids, principal),
  };
}

/**
 * M2 step 5 (breakdown §2.5): `core/providers`. Keys stay in the vault: the module only claims a
 * Secure Form into it and hands `secret://` references to provider-net (§4.1 rule 1). Its boot work
 * (seed, discovery, polls, stale sync) is started by `compose` once model-policy is wired, and
 * never in safe mode.
 */
export function buildProviders(
  k: Kernel,
  deps: {
    secrets: Secrets;
    storage: Storage;
    catalogue: CatalogueModule;
    net: ProviderNet;
    agentRefs: AgentModelRefs;
    policy: Late<ModelPolicyModule>;
    /** M's verified read of the R102 consent (adv-m3 tools #2). */
    rotationConsent?: (credentialId: string) => boolean;
  },
): Providers {
  const providers = createProviders({
    ...(deps.rotationConsent ? { rotationConsent: deps.rotationConsent } : {}),
    db: k.db,
    feed: k.feed,
    events: k.events,
    bus: k.domainBus,
    clock: k.clock,
    ids: k.ids,
    logger: k.logger,
    secrets: deps.secrets.store,
    removeConsents(tx, ids, by) {
      if (!ids.length || deps.secrets.vault.state() === 'uninitialized') return;
      // Provider removals are synchronous. Persist the deletion markers in the same write and
      // sign them immediately after commit if unlocked, otherwise at the next unlock.
      for (const id of ids) deps.secrets.vault.revokeCovered(tx, 'provider_credentials', id, by);
      tx.afterCommit(() => {
        if (deps.secrets.vault.state() === 'unlocked') void deps.secrets.rowMac.load();
      });
    },
    secretInfo: deps.secrets.info,
    net: providerNetOf(deps.net),
    catalogue: catalogueLookupOf(deps.catalogue),
    prices: priceLookupOf(deps.catalogue),
    agents: deps.agentRefs,
    defaults: defaultsHooksOf(deps.policy),
    jobs: pullJobsOf(deps.storage),
    settings: settingsOverRepo(k.settings),
  });
  k.bus.on('core.stopping', () => providers.stop());
  return providers;
}
