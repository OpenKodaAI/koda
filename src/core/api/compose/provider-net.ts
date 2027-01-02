import type { CatalogueModule } from '../../catalogue';
import {
  createProviderNet,
  createScriptedModels,
  type DesktopServer,
  type EffortMapper,
  type ProviderNet,
  type ScriptedModels,
} from '../../provider-net';
import type { Providers } from '../../providers';
import type { SecretRedactor, Secrets } from '../../secrets';
import type { UsageLedger } from '../../usage';
import type { Late } from './late';
import type { Kernel } from './types';

/** Catalogue's `Effort` as provider-net's mapper: an empty fragment sends nothing (`null`). */
export function effortMapperOf(catalogue: {
  effort: Pick<CatalogueModule['effort'], 'resolve' | 'native'>;
}): EffortMapper {
  return {
    resolve: (saved, efforts) => catalogue.effort.resolve(saved, efforts),
    native(profile, level) {
      const call = catalogue.effort.native(profile, level);
      return Object.keys(call.providerOptions).length === 0 ? null : call.providerOptions;
    },
  };
}

/** Hosts of the user-configured base URLs as stored (the user part of the egress allow-list). */
export function userHostsOf(providers: Late<Pick<Providers, 'userBaseUrls'>>): {
  hosts(): readonly string[];
} {
  return {
    hosts: () =>
      providers
        .get()
        .userBaseUrls()
        .flatMap((raw) => {
          try {
            return [new URL(raw).hostname];
          } catch {
            return [];
          }
        }),
  };
}

/**
 * Step 4 of the M2 breakdown §2.5 (L04 §5.5, §5.7, §5.10, §7): the only Core code that opens
 * sockets. Keys are resolved from the vault per request (`SecretStore.resolve`), vendor text passes
 * the Core's one redactor, every model call writes its ledger row through usage's `record`. Model
 * targets and user base-URL hosts are providers' (step 5, late). Nothing here arms a timer or opens
 * a socket until a module asks, so safe mode needs no branch; `compose` calls `close()` at shutdown.
 */
export function buildProviderNet(
  k: Kernel,
  deps: {
    secrets: Secrets;
    redactor: SecretRedactor;
    usage: UsageLedger;
    catalogue: CatalogueModule;
    providers: Late<Providers>;
    pin: (agentId: string, modelId: string) => string | null;
    desktopServer?: DesktopServer | undefined;
  },
): ProviderNet & { scripted: ScriptedModels | undefined } {
  const network = k.ports.network ?? {};
  // R125, test builds only: the Core's scripted player behind `test.fakeModel.*`, unless the host
  // injected its own fake model. Release builds compile this out (L28 AC 12).
  const scripted =
    __KODA_TEST_HOOKS__ && !k.ports.fakeModel ? createScriptedModels(k.clock) : undefined;
  const net = createProviderNet({
    logger: k.logger,
    clock: k.clock,
    ids: k.ids,
    secrets: deps.secrets.store,
    redactor: deps.redactor,
    usage: { record: (event) => deps.usage.record(event) },
    effort: effortMapperOf(deps.catalogue),
    targets: {
      target: (modelId, credentialId) => deps.providers.get().targets.target(modelId, credentialId),
    },
    pin: deps.pin,
    userHosts: userHostsOf(deps.providers),
    proxy: network.proxy,
    desktopServer: deps.desktopServer,
    resolver: network.resolver,
    testBase: __KODA_TEST_HOOKS__ ? network.testProviderBase : undefined,
    testModels: __KODA_TEST_HOOKS__ ? network.testModels : undefined,
    scripted: __KODA_TEST_HOOKS__ ? scripted : undefined,
  });
  return Object.assign(net, { scripted });
}
