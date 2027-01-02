import type {
  EffortLevel,
  FieldSource,
  ModelProfile,
  ModelRuntime,
  ProfileSource,
} from '@koda/contracts/entities/model';
import type { PriceRule, PriceRuleSource } from '@koda/contracts/entities/price';
import type { ProviderBrand } from '@koda/contracts/entities/provider';
import type { Id } from '@koda/contracts/ids';
import type { JsonValue } from '../db';

/**
 * Ports of the catalogue module (L04 §2.4–§2.6, §5.3, §5.6; M2 breakdown §3 A): the merged model
 * catalogue, versioned price rules and effort resolution. It owns `catalogue_snapshots`,
 * `model_overrides` and `price_rules`, and never writes `models` (L04 AC 37: a refresh never
 * enables a model).
 */

// ---------------------------------------------------------------------------------------------
// Offered

/** Per-field winning source of a merged profile (L04 §5.3; the Models drawer). */
export type ProfileSources = Partial<Record<keyof ModelProfile, FieldSource>>;

/** Data a runtime or local server reported for a model (L04 §5.3 layer 4). */
export interface ReportedProfile {
  source: 'runtime' | 'local-server';
  fields: Partial<ModelProfile>;
}

/** What a model sync knows about a listed model when the catalogue has none (L04 §5.4 step 2). */
export interface ListingFacts {
  name?: string;
  contextWindow?: number;
  tools?: boolean;
}

export interface ProfileRequest {
  /** Selects the native effort family (L04 §5.6). */
  brand: ProviderBrand;
  /** `null` = unknown to the catalogue (inferred profile). */
  catalogueKey: string | null;
  slug: string;
  reported?: ReportedProfile;
  listing?: ListingFacts;
  /** A `local` connection: `tier = local`, no price (L04 §5.4, §5.7). */
  local?: boolean;
}

export interface MergedProfile {
  profile: ModelProfile;
  sources: ProfileSources;
  /** L04 §2.3 `profile_source` for the `models` row. */
  profileSource: ProfileSource;
}

/** One model of a brand's catalogue (L04 §5.3). */
export interface CatalogueModel {
  catalogueKey: string;
  slug: string;
}

/** What changed, for consumers that re-project (`models` rows, L04 §5.4 "on catalogue refresh"). */
export interface CatalogueChange {
  reason: 'refresh' | 'override';
  /** Catalogue keys whose profile or price may differ. */
  keys: readonly string[];
}

export interface Catalogue {
  /** The catalogue key of `slug` at a models.dev provider, directly or through an alias (§5.4). */
  lookup(catalogueProvider: string, slug: string): string | undefined;
  /** The catalogue models of a brand (none for brands without a models.dev provider). */
  brandModels(brand: ProviderBrand): readonly CatalogueModel[];
  /** The merged profile by the §5.3 order, with the winning source per field. */
  profile(request: ProfileRequest): MergedProfile;
  /** Called after a refresh or an override changed profiles or prices; returns the unsubscribe. */
  onRefreshed(listener: (change: CatalogueChange) => void): () => void;
}

/** A price rule version (L04 §2.5). */
export interface PriceRuleVersion {
  id: Id<'prr'>;
  version: number;
  source: PriceRuleSource;
  effectiveFrom: number;
  rule: PriceRule;
}

export interface PriceRules {
  /**
   * The rule a call at `at` (UTC ms) is priced with: the newest `user` rule with `effective_from ≤
   * at`, else the newest rule of any source (L04 §2.5). A price that was taken back counts no more.
   * `null` = price unknown.
   */
  priceRuleAt(catalogueKey: string, at: number): PriceRuleVersion | null;
  /** `priceRuleAt(key, now)`. */
  current(catalogueKey: string): PriceRuleVersion | null;
}

/** The exact `providerOptions` fragment of one level (L04 §5.6, AC 9). */
export type ProviderOptions = Record<string, Record<string, JsonValue>>;

export interface NativeEffortCall {
  /** The level actually sent (rounded by §5.6); `null` = no control, nothing is sent. */
  effective: EffortLevel | null;
  adjusted: boolean;
  /** Empty when nothing is sent, or for CLI runtimes (L05 reads `cli`). */
  providerOptions: ProviderOptions;
  /** The value passed to a CLI runtime (L05 §5.6). */
  cli?: string;
}

/** What a program or a vendor's list says about the levels of one model (L04 §5.4, §5.6). */
export interface StatedEffort {
  brand: ProviderBrand;
  runtime: ModelRuntime;
  slug: string;
  /** `null` = it does not say. */
  levels: readonly EffortLevel[] | null;
  preferred?: EffortLevel | null;
  maxOutput: number;
}

export interface Effort {
  /** L04 §5.6 rounding. */
  resolve(
    saved: EffortLevel,
    efforts: readonly EffortLevel[],
  ): { effective: EffortLevel | null; adjusted: boolean };
  /** Rounds `level` for `profile` and returns what to send (AI SDK 7 `providerOptions`). */
  native(profile: ModelProfile, level: EffortLevel): NativeEffortCall;
  /** The effort fields of a model from the levels that were stated for it. */
  stated(input: StatedEffort): Pick<ModelProfile, 'efforts' | 'defaultEffort' | 'effortMap'>;
}

// ---------------------------------------------------------------------------------------------
// Needed

/** A `models` row as the providers module (package B) knows it. */
export interface ModelRowInfo {
  id: string;
  connectionId: Id<'prv'>;
  brand: ProviderBrand;
  slug: string;
  catalogueKey: string | null;
  profile: ModelProfile;
  profileSource: ProfileSource;
  local: boolean;
  reported?: ReportedProfile;
}

/** Read port onto the providers directory (package B; `noModelDirectory` until it lands). */
export interface ModelDirectory {
  /** The connection `providers.catalogue` shows a brand's models under (the seeded row), if any. */
  brandConnection(brand: ProviderBrand): Id<'prv'> | null;
  model(modelId: string): ModelRowInfo | undefined;
  /** Whether a `models` row carries `catalogueKey` (an override may outlive a catalogue entry). */
  hasCatalogueKey(catalogueKey: string): boolean;
}

export type CatalogueFetchResult =
  { notModified: true } | { notModified: false; body: Uint8Array; etag: string | null };

/**
 * The models.dev download (package D, provider-net's funnel; L03 §5.11 `catalogue` row): `https`,
 * `models.dev` only, no off-host redirect, `If-None-Match`, gzip accepted and decoded, the body
 * cut at `maxBytes` (decoded). Network failures throw their `provider.*` code.
 */
export interface CatalogueFetch {
  fetchCatalogue(request: {
    etag: string | null;
    timeoutMs: number;
    maxBytes: number;
  }): Promise<CatalogueFetchResult>;
}

/** Settings the refresh reads at each decision (L26 registry keys). */
export interface CatalogueSettings {
  /** `catalogue.refreshHours`, 6–168. */
  refreshHours(): Promise<number>;
  /** `catalogue.networkRefresh` (Settings → Privacy). */
  networkRefresh(): Promise<boolean>;
}

/** The bundled read-only files (`resources/`), packaged or from the source tree. */
export interface Resources {
  /** The bytes of `name`, or `undefined` when the file is absent. */
  read(name: 'catalogue.json.gz' | 'models.overrides.json' | 'plans.json'): Uint8Array | undefined;
}
