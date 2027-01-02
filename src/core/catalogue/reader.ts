import type { ModelProfilePatch } from '@koda/contracts/rpc/providers';
import { BRANDS } from '@koda/contracts/providers/brands';
import { KodaError } from '../kernel';
import type { CatalogueEntry } from './map-entry';
import { mergeProfile, type MergeLayers, type MergeOutcome } from './merge';
import type { KodaOverrides, UserOverrides } from './overrides';
import type {
  Catalogue,
  CatalogueChange,
  CatalogueModel,
  MergedProfile,
  PriceRules,
  ProfileRequest,
} from './ports';

/**
 * The in-memory catalogue (L04 §5.3): the parsed bundled and remote snapshots and the Koda
 * overrides file, swapped as one pointer after a refresh (L04 §8). Profiles are merged on read,
 * so an override or a refresh shows at once.
 */

export interface CatalogueState {
  bundled: ReadonlyMap<string, CatalogueEntry>;
  remote: ReadonlyMap<string, CatalogueEntry> | null;
  koda: KodaOverrides;
}

/** The remote entry of `key` when there is one, else the bundled (the §5.3 snapshot order). */
/** The Koda override layers for a key, in order: provider, family (L04 §5.3), model. */
function kodaLayers(state: CatalogueState, key: string): (ModelProfilePatch | undefined)[] {
  const family = effectiveEntry(state, key)?.fields.family;
  return [
    state.koda.providers[providerOf(key)],
    family === undefined ? undefined : state.koda.families[family],
    state.koda.models[key],
  ];
}

export function effectiveEntry(state: CatalogueState, key: string): CatalogueEntry | undefined {
  return state.remote?.get(key) ?? state.bundled.get(key);
}

/** Every key of both snapshots with its effective entry. */
export function effectiveEntries(state: CatalogueState): Map<string, CatalogueEntry> {
  const out = new Map(state.bundled);
  for (const [key, entry] of state.remote ?? []) out.set(key, entry);
  return out;
}

const providerOf = (key: string) => key.slice(0, key.indexOf('/'));

export interface CatalogueReader extends Catalogue {
  /**
   * The merge with an explicit user patch (`undefined` = the stored one), for validating a new
   * override before it is written.
   */
  merge(request: ProfileRequest, user?: ModelProfilePatch | null): MergeOutcome;
  notify(change: CatalogueChange): void;
}

export function createCatalogueReader(deps: {
  state: () => CatalogueState;
  priceRules: PriceRules;
  userOverrides: UserOverrides;
}): CatalogueReader {
  const listeners = new Set<(change: CatalogueChange) => void>();

  const layers = (
    request: ProfileRequest,
    user: ModelProfilePatch | null | undefined,
  ): MergeLayers => {
    const state = deps.state();
    const key = request.catalogueKey;
    const local = request.local === true;
    const price = key !== null && !local ? deps.priceRules.current(key) : null;
    return {
      brand: request.brand,
      slug: request.slug,
      local,
      bundled: key === null ? undefined : state.bundled.get(key),
      remote: key === null ? undefined : state.remote?.get(key),
      koda: key === null ? [] : kodaLayers(state, key),
      reported: request.reported,
      listing: request.listing,
      user:
        user === null
          ? undefined
          : (user ?? (key === null ? undefined : deps.userOverrides.get(key))),
      outputPriceMicro: price?.rule.base.output ?? null,
    };
  };

  const merge = (request: ProfileRequest, user?: ModelProfilePatch | null) =>
    mergeProfile(layers(request, user));

  return {
    merge,
    notify(change) {
      for (const listener of listeners) listener(change);
    },
    lookup(catalogueProvider, slug) {
      const state = deps.state();
      const key = `${catalogueProvider}/${slug}`;
      // models.dev lacks some models that only hear or speak. An entry of the overrides file that
      // states the kind describes one of them as a whole (L04 §5.3, R5939).
      if (effectiveEntry(state, key) || state.koda.models[key]?.kind) return key;
      const alias = state.koda.aliases[key];
      return alias !== undefined && effectiveEntry(state, alias) ? alias : undefined;
    },
    brandModels(brand) {
      const provider = BRANDS[brand].catalogueProvider;
      if (provider === null) return [];
      const models: CatalogueModel[] = [];
      for (const [key, entry] of effectiveEntries(deps.state())) {
        if (entry.provider === provider) models.push({ catalogueKey: key, slug: entry.slug });
      }
      return models.sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
    },
    profile(request): MergedProfile {
      // A stored patch or a bundled correction that no longer fits the schema degrades to the
      // layers below it rather than breaking every reader of the model.
      for (const attempt of [
        () => merge(request),
        () => merge(request, null),
        () => mergeProfile({ ...layers(request, null), koda: [], reported: undefined }),
      ]) {
        const outcome = attempt();
        if (outcome.ok) {
          return {
            profile: outcome.profile,
            sources: outcome.sources,
            profileSource: outcome.profileSource,
          };
        }
      }
      throw new KodaError('core.internal', { detail: `no valid profile for ${request.slug}` });
    },
    onRefreshed(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
