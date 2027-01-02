import {
  ModelProfileSchema,
  type EffortLevel,
  type FieldSource,
  type ModelProfile,
  type ModelTier,
  type ProfileSource,
} from '@koda/contracts/entities/model';
import type { ModelProfilePatch } from '@koda/contracts/rpc/providers';
import type { ProviderBrand } from '@koda/contracts/entities/provider';
import { BRANDS } from '@koda/contracts/providers/brands';
import { resolveEffort } from './effort';
import { completeEffortMap, familyFor } from './families';
import type { CatalogueEntry } from './map-entry';
import { applyPatch } from './overrides';
import type { ListingFacts, ProfileSources, ReportedProfile } from './ports';

/**
 * The §5.3 merge (later wins, field by field): bundled snapshot < remote snapshot < Koda overrides
 * file < runtime/local-server reported data < user overrides. Fields no layer states keep the
 * "absent" values of §2.6 (source `inferred`), and the inferred profile of §5.4 step 2 is the same
 * merge with no catalogue layer.
 */

export interface MergeLayers {
  brand: ProviderBrand;
  slug: string;
  local: boolean;
  bundled?: CatalogueEntry | undefined;
  remote?: CatalogueEntry | undefined;
  koda?: readonly (ModelProfilePatch | undefined)[];
  reported?: ReportedProfile | undefined;
  listing?: ListingFacts | undefined;
  user?: ModelProfilePatch | undefined;
  /** Output price of the current rule, micro-USD/MTok; `null` = unknown (§5.4 tier rule). */
  outputPriceMicro: number | null;
}

export type MergeOutcome =
  | { ok: true; profile: ModelProfile; sources: ProfileSources; profileSource: ProfileSource }
  | { ok: false; detail: string };

/** L04 §5.4: ≥ $10/MTok output `flagship`, ≥ $2 `balanced`, below `fast`; unknown `balanced`. */
export function tierByPrice(outputMicro: number | null): ModelTier {
  if (outputMicro === null) return 'balanced';
  if (outputMicro >= 10_000_000) return 'flagship';
  if (outputMicro >= 2_000_000) return 'balanced';
  return 'fast';
}

function runtimeOf(brand: ProviderBrand): ModelProfile['runtime'] {
  if (brand === 'copilot') return 'copilot';
  return BRANDS[brand].credentialKinds.every((kind) => kind === 'cli') ? 'acp' : 'native';
}

/** §2.6 "absent" values, and §5.4 step 2's inferred profile (8,192 context, 4,096 output). */
function absent(slug: string, brand: ProviderBrand): Partial<ModelProfile> {
  return {
    slug,
    name: slug,
    family: brand,
    kind: 'chat',
    input: ['text'],
    output: ['text'],
    tools: false,
    structuredOutput: false,
    code: false,
    contextWindow: 8_192,
    maxOutput: 4_096,
    promptCaching: 'none',
    cacheTtls: [],
    nativeCompaction: null,
    contextEditing: false,
    nativeToolSearch: false,
    tokenCountEndpoint: false,
    webSearch: false,
    computerUse: null,
    efforts: [],
    defaultEffort: null,
    effortMap: {},
    runtime: runtimeOf(brand),
    deprecated: false,
    openWeights: false,
  };
}

function listingFields(listing: ListingFacts): Partial<ModelProfile> {
  const out: Partial<ModelProfile> = {};
  if (listing.name !== undefined) out.name = listing.name;
  if (listing.contextWindow !== undefined) out.contextWindow = listing.contextWindow;
  if (listing.tools !== undefined) out.tools = listing.tools;
  return out;
}

export function mergeProfile(layers: MergeLayers): MergeOutcome {
  const draft = absent(layers.slug, layers.brand);
  const sources: ProfileSources = {};
  for (const key of Object.keys(draft)) sources[key as keyof ModelProfile] = 'inferred';
  const apply = (
    patch: Partial<ModelProfile> | ModelProfilePatch | undefined,
    source: FieldSource,
  ) => {
    if (!patch) return;
    for (const key of applyPatch(draft, patch)) sources[key] = source;
  };
  if (layers.listing) apply(listingFields(layers.listing), 'inferred');
  apply(layers.bundled?.fields, 'bundled');
  apply(layers.remote?.fields, 'remote');
  for (const patch of layers.koda ?? []) apply(patch, 'koda-overrides');
  if (layers.reported) apply(layers.reported.fields, layers.reported.source);
  // A user can opt out, but only the publisher or a verified listing can offer a server tool.
  const user =
    layers.user?.webSearch && !draft.webSearch
      ? { ...layers.user, webSearch: undefined }
      : layers.user;
  apply(user, 'user');
  draft.slug = layers.slug;

  if (sources.tier === undefined) {
    draft.tier = layers.local ? 'local' : tierByPrice(layers.outputPriceMicro);
    sources.tier = 'inferred';
  }

  // Every listed level needs its exact native mapping (§5.6, AC 9).
  const efforts = [...(draft.efforts ?? [])];
  const maxOutput = draft.maxOutput ?? 4_096;
  const { effortMap, unmapped } = completeEffortMap(
    familyFor(layers.brand, draft.runtime ?? 'native'),
    efforts,
    draft.effortMap ?? {},
    maxOutput,
  );
  if (unmapped.length > 0 && sources.efforts === 'user') {
    return { ok: false, detail: `no native mapping for ${unmapped.join(', ')}` };
  }
  draft.efforts = efforts.filter((level) => !unmapped.includes(level));
  draft.effortMap = effortMap;

  const listed: readonly EffortLevel[] = draft.efforts;
  if (listed.length === 0) draft.defaultEffort = null;
  else if (
    draft.defaultEffort === null ||
    draft.defaultEffort === undefined ||
    !listed.includes(draft.defaultEffort)
  ) {
    if (sources.defaultEffort === 'user') {
      return { ok: false, detail: 'defaultEffort is not one of efforts' };
    }
    draft.defaultEffort = resolveEffort('medium', listed).effective;
    sources.defaultEffort = 'inferred';
  }

  const parsed = ModelProfileSchema.safeParse(draft);
  if (!parsed.success) {
    const paths = parsed.error.issues.map((issue) => issue.path.join('.') || '(root)');
    return { ok: false, detail: `invalid profile at ${paths.slice(0, 5).join(', ')}` };
  }
  let profileSource: ProfileSource = 'inferred';
  if (layers.bundled || layers.remote) profileSource = 'catalogue';
  else if (layers.reported) profileSource = layers.reported.source;
  if (layers.user && Object.keys(layers.user).length > 0) profileSource = 'override';
  return { ok: true, profile: parsed.data, sources, profileSource };
}
