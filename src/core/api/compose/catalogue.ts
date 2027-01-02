import { isId } from '@koda/contracts/ids';
import {
  createCatalogue,
  createResources,
  resourceDirs,
  type CatalogueFetch,
  type CatalogueModule,
  type ModelDirectory,
  type ReportedProfile,
} from '../../catalogue';
import type { ProviderNet } from '../../provider-net';
import type { ModelInfo, Providers } from '../../providers';
import type { SettingsService } from '../../settings';
import type { Late } from './late';
import type { Kernel } from './types';

/**
 * Catalogue's `CatalogueFetch` over provider-net's (L03 §5.11 consumer `catalogue`). Provider-net
 * applies the same limits the catalogue asks for (15 s, 25 MB decoded, no redirect, https only):
 * they are its own, so `timeoutMs` and `maxBytes` are not passed on.
 */
export function catalogueFetchOf(net: Late<Pick<ProviderNet, 'fetchCatalogue'>>): CatalogueFetch {
  return {
    async fetchCatalogue(request) {
      const result = await net.get().fetchCatalogue({ etag: request.etag });
      return result.status === 'not-modified'
        ? { notModified: true }
        : { notModified: false, body: result.body, etag: result.etag };
    },
  };
}

/**
 * What the program of a subscription reported, which wins over the catalogue's own fields (L04
 * §5.3 layer 4). The row keeps it, since the program is not asked again between two syncs. Without
 * it a model that the vendor's API has too would show the levels of that API.
 */
function reportedOf(model: ModelInfo): ReportedProfile | undefined {
  // A model that the catalogue does not know is read as stored (`rowProfile`).
  if (model.profileSource !== 'runtime' || model.catalogueKey === null) return undefined;
  const { runtime, efforts, defaultEffort, effortMap, webSearch } = model.profile;
  return { source: 'runtime', fields: { runtime, efforts, defaultEffort, effortMap, webSearch } };
}

/** Catalogue's read port onto the providers directory (the seeded brand rows, `models` rows). */
export function modelDirectoryOf(providers: Late<Pick<Providers, 'directory'>>): ModelDirectory {
  return {
    brandConnection(brand) {
      const row = providers
        .get()
        .directory.connections()
        .find((c) => c.brand === brand && !c.removable);
      return row && isId('prv', row.id) ? row.id : null;
    },
    model(modelId) {
      const { directory } = providers.get();
      const model = directory.model(modelId);
      const connection = model && directory.connection(model.connectionId);
      if (!model || !connection || !isId('prv', connection.id)) return undefined;
      const reported = reportedOf(model);
      return {
        id: model.id,
        connectionId: connection.id,
        brand: connection.brand,
        slug: model.slug,
        catalogueKey: model.catalogueKey,
        profile: model.profile,
        profileSource: model.profileSource,
        local: connection.defaultCredentialKind === 'local',
        ...(reported ? { reported } : {}),
      };
    },
    hasCatalogueKey(catalogueKey) {
      return providers
        .get()
        .directory.models()
        .some((model) => model.catalogueKey === catalogueKey);
    },
  };
}

/**
 * Step 2 of the M2 breakdown §2.5 (L04 §5.3): the catalogue, price rules and effort. The bundled
 * snapshot comes from the `resources/` folder the host names (`CorePorts.resourcesDir`), else the
 * packaged app's or the nearest one above this bundle. The models.dev download is provider-net's
 * (step 4) and the model rows the providers directory's (step 5): both late, read at call time.
 * The background refresh (boot + 60 s) is started by `compose` outside safe mode (L01 §5.3).
 */
export function buildCatalogue(
  k: Kernel,
  deps: { settings: SettingsService; net: Late<ProviderNet>; providers: Late<Providers> },
): CatalogueModule {
  const read = deps.settings.settings;
  const dir = k.ports.resourcesDir;
  return createCatalogue({
    db: k.db,
    feed: k.feed,
    meta: k.meta,
    clock: k.clock,
    ids: k.ids,
    logger: k.logger,
    domainBus: k.domainBus,
    events: k.events,
    resources: createResources(dir === undefined ? resourceDirs(import.meta.url) : [dir]),
    fetch: catalogueFetchOf(deps.net),
    settings: {
      refreshHours: () => read.get('catalogue.refreshHours'),
      networkRefresh: () => read.get('catalogue.networkRefresh'),
    },
    directory: modelDirectoryOf(deps.providers),
  });
}
