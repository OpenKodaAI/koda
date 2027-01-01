import type { Id } from '@koda/contracts/ids';
import type { EffortLevel, ModelProfile } from '@koda/contracts/entities/model';
import {
  PriceRuleSchema,
  type PriceRule,
  type PriceRuleSource,
} from '@koda/contracts/entities/price';
import type { ModelView, ProviderBrand } from '@koda/contracts/entities/provider';
import type { ModelProfilePatch } from '@koda/contracts/rpc/providers';
import { KodaError, type Clock, type DomainBus } from '../kernel';
import type { ChangeFeed, CommandResult, Db } from '../db';
import { resolveEffort } from './effort';
import { brandOfProvider } from './map-entry';
import type { UserOverrides } from './overrides';
import type { MergedProfile, ModelDirectory, ModelRowInfo, ProfileSources } from './ports';
import { canonical, type PriceRuleStore } from './price-rules';
import type { CatalogueReader } from './reader';
import type { RefreshOutcome } from './refresh';
import { modelView } from './views';

/**
 * The six `providers.*` procedures package A serves (L04 §3; `routes/catalogue.ts`). Commands
 * write and publish `providers` in one transaction and return `{ value, changeSeq }`.
 */

export type ProfileResult = ModelProfile & {
  catalogueKey: string | null;
  price: PriceRule | null;
  priceSource: PriceRuleSource | null;
  sources: ProfileSources;
};

export interface CatalogueApi {
  catalogue(input: { brand: ProviderBrand }): ModelView[];
  profile(input: { modelId: string }): ProfileResult;
  resolveEffort(input: { modelId: string; effort: EffortLevel }): {
    effective: EffortLevel | null;
    adjusted: boolean;
  };
  setModelOverride(input: {
    catalogueKey: string;
    patch: ModelProfilePatch;
  }): CommandResult<ModelProfile>;
  setPriceOverride(input: {
    catalogueKey: string;
    rule: PriceRule | null;
  }): CommandResult<{ id: Id<'prr'>; version: number }>;
  refreshCatalogue(
    input: object,
  ): Promise<CommandResult<{ changedModels: number; newPriceVersions: number }>>;
}

const slugOfKey = (key: string) => key.slice(key.indexOf('/') + 1);
const providerOfKey = (key: string) => key.slice(0, key.indexOf('/'));

/** A row's profile as merged now (overrides and refreshes since its sync show at once). */
export function rowProfile(reader: CatalogueReader, row: ModelRowInfo): MergedProfile {
  if (row.catalogueKey === null && !row.reported) {
    const source =
      row.profileSource === 'local-server' || row.profileSource === 'runtime'
        ? row.profileSource
        : 'inferred';
    const sources: ProfileSources = {};
    for (const key of Object.keys(row.profile)) sources[key as keyof ModelProfile] = source;
    return { profile: row.profile, sources, profileSource: row.profileSource };
  }
  return reader.profile({
    brand: row.brand,
    catalogueKey: row.catalogueKey,
    slug: row.slug,
    local: row.local,
    ...(row.reported ? { reported: row.reported } : {}),
  });
}

export function createCatalogueApi(deps: {
  db: Db;
  feed: ChangeFeed;
  clock: Clock;
  domainBus: DomainBus;
  directory: ModelDirectory;
  reader: CatalogueReader;
  priceRules: PriceRuleStore;
  userOverrides: UserOverrides;
  refresh: () => Promise<RefreshOutcome>;
}): CatalogueApi {
  const { db, feed, reader, priceRules, directory } = deps;

  /** An override names a key the catalogue has, or one a model row still carries (L04 §3). */
  const assertKnownKey = (catalogueKey: string) => {
    const known =
      reader.lookup(providerOfKey(catalogueKey), slugOfKey(catalogueKey)) === catalogueKey ||
      directory.hasCatalogueKey(catalogueKey);
    if (!known)
      throw new KodaError('provider.override_invalid', { detail: 'unknown catalogue key' });
  };

  const row = (modelId: string) => {
    const found = directory.model(modelId);
    if (!found) throw new KodaError('provider.model_not_found', { params: { modelId } });
    return found;
  };

  return {
    catalogue({ brand }) {
      const providerId = directory.brandConnection(brand);
      if (providerId === null) return [];
      const local = brand === 'ollama';
      return reader.brandModels(brand).map(({ catalogueKey, slug }) => {
        const merged = reader.profile({ brand, catalogueKey, slug, local });
        return modelView({
          id: `${providerId}:${slug}`,
          providerId,
          profile: merged.profile,
          profileSource: merged.profileSource,
          price: local ? null : (priceRules.current(catalogueKey)?.rule ?? null),
          local,
          enabled: false,
          available: true,
        });
      });
    },
    profile({ modelId }) {
      const found = row(modelId);
      const merged = rowProfile(reader, found);
      const { catalogueKey } = found;
      const price = found.local || catalogueKey === null ? null : priceRules.current(catalogueKey);
      return {
        ...merged.profile,
        catalogueKey,
        price: price?.rule ?? null,
        priceSource: price?.source ?? null,
        sources: merged.sources,
      };
    },
    resolveEffort({ modelId, effort }) {
      // L04 §3: no errors. A model without a row has no known control, like one without levels.
      const found = directory.model(modelId);
      if (!found) return { effective: null, adjusted: false };
      return resolveEffort(effort, rowProfile(reader, found).profile.efforts);
    },
    setModelOverride({ catalogueKey, patch }) {
      assertKnownKey(catalogueKey);
      const request = {
        brand: brandOfProvider(providerOfKey(catalogueKey)),
        catalogueKey,
        slug: slugOfKey(catalogueKey),
      };
      const outcome = reader.merge(request, Object.keys(patch).length === 0 ? null : patch);
      if (!outcome.ok) {
        throw new KodaError('provider.override_invalid', { detail: outcome.detail });
      }
      const changeSeq = db.write((tx) => {
        deps.userOverrides.put(tx, catalogueKey, patch, deps.clock.now());
        return feed.append(tx, [{ topic: 'providers', entityId: null, op: 'invalidate' }]);
      });
      reader.notify({ reason: 'override', keys: [catalogueKey] });
      return { value: outcome.profile, changeSeq };
    },
    setPriceOverride({ catalogueKey, rule }) {
      const tiers = rule?.tiers ?? [];
      const ascending = tiers.every(
        (tier, i) => i === 0 || (tiers[i - 1]?.aboveTokens ?? 0) < tier.aboveTokens,
      );
      if (rule !== null && !PriceRuleSchema.safeParse(rule).success) {
        throw new KodaError('provider.override_invalid', {
          detail: 'rule does not fit the schema',
        });
      }
      if (!ascending) {
        throw new KodaError('provider.override_invalid', {
          detail: 'tiers must ascend by aboveTokens',
        });
      }
      assertKnownKey(catalogueKey);
      // A retry of the same rule is not a new version (L04 §2.5): answer with the stored one.
      const last = priceRules.lastUser(catalogueKey);
      if (last && canonical(last.rule) === canonical(rule)) {
        return { value: { id: last.id, version: last.version }, changeSeq: feed.head() };
      }
      const { ref, changeSeq } = db.write((tx) => {
        const added = priceRules.append(tx, catalogueKey, 'user', rule);
        tx.afterCommit(() =>
          deps.domainBus.emit('price_rule.added', {
            priceRuleId: added.id,
            version: added.version,
          }),
        );
        return {
          ref: added,
          changeSeq: feed.append(tx, [{ topic: 'providers', entityId: null, op: 'invalidate' }]),
        };
      });
      reader.notify({ reason: 'override', keys: [catalogueKey] });
      return { value: ref, changeSeq };
    },
    async refreshCatalogue() {
      const { changedModels, newPriceVersions, changeSeq } = await deps.refresh();
      return { value: { changedModels, newPriceVersions }, changeSeq };
    },
  };
}
