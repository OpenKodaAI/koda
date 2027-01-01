import type { Model as LegacyModel, Provider as LegacyProvider } from '@/domain';
import type { ModelDefaults, ModelProfile } from '@koda/contracts/entities/model';
import type { PriceRule } from '@koda/contracts/entities/price';
import type { ProviderBrand } from '@koda/contracts/entities/provider';
import { BRANDS, SEEDED_BRANDS } from '@koda/contracts/providers/brands';
import { providers as legacyProviders } from '../../mocks/providers';
import { fixtureId } from './kernel';
import type { MockSeedName } from './seed';
import {
  defaultEffortOf,
  type ConnectionId,
  type CredentialId,
  type MockConnection,
  type MockCredential,
  type MockLocalServer,
  type MockModel,
  type MockProvidersSeed,
} from './providers-state';

/**
 * The providers fixtures of the mock Core (M2 breakdown §3 R-a), built from `mocks/providers.ts`.
 * `?seed=empty` equals a fresh real Core: one disconnected, non-removable row per seeded brand
 * (names and order from `providers/brands.ts`), no credential, no model, empty defaults. The demo
 * seed keeps the screens rich: connection ids `fixtureId('prv', <legacy slug>)`, model ids
 * `<prv_id>:<slug>`.
 */

/** The connection id of a legacy fixture provider (`anthropic` → `prv_…`). */
export function seededConnectionId(slug: string): ConnectionId {
  return fixtureId('prv', slug);
}

/** The model id of a legacy fixture model (`claude-opus-5-5` → `prv_…:claude-opus-5-5`). */
export function seededModelId(providerSlug: string, slug: string): `prv_${string}:${string}` {
  return `${seededConnectionId(providerSlug)}:${slug}`;
}

function family(slug: string): string {
  const head = slug.split('/').pop() ?? slug;
  return head.split(/[-:.]/)[0] || 'model';
}

/**
 * Prompt caching as the Core's catalogue maps it (L04 §2.6, §5.3): Claude families are
 * `explicit` with the `5m` TTL only (no verified 1h write price); a model with a cache-read price
 * caches by itself (`automatic`, the OpenAI shape); others `none`.
 */
function cachingOf(model: LegacyModel): Pick<ModelProfile, 'promptCaching' | 'cacheTtls'> {
  if (model.tier === 'local') return { promptCaching: 'none', cacheTtls: [] };
  if (/^claude-/.test(model.slug)) return { promptCaching: 'explicit', cacheTtls: ['5m'] };
  if (/^(gpt-|o\d)/.test(model.slug)) return { promptCaching: 'automatic', cacheTtls: [] };
  return { promptCaching: 'none', cacheTtls: [] };
}

/** A full L04 §2.6 profile for a fixture model; capability fields default to "absent". */
export function profileOf(model: LegacyModel, runtime: ModelProfile['runtime']): ModelProfile {
  const has = (capability: LegacyModel['capabilities'][number]) =>
    model.capabilities.includes(capability);
  return {
    slug: model.slug,
    name: model.name,
    family: family(model.slug),
    ...(model.description ? { description: model.description } : {}),
    kind: 'chat',
    tier: model.tier,
    input: [
      'text',
      ...(has('vision') ? (['image'] as const) : []),
      ...(has('audio') ? (['audio'] as const) : []),
    ],
    output: has('audio') ? ['text', 'audio'] : ['text'],
    tools: has('tools'),
    structuredOutput: has('tools'),
    code: has('code'),
    contextWindow: model.contextWindow,
    maxOutput: Math.min(128_000, Math.floor(model.contextWindow / 4)),
    ...cachingOf(model),
    nativeCompaction: null,
    contextEditing: false,
    nativeToolSearch: false,
    tokenCountEndpoint: false,
    webSearch: false,
    computerUse: null,
    efforts: [...model.efforts],
    defaultEffort: defaultEffortOf(model.efforts),
    effortMap: {},
    runtime,
    deprecated: false,
    openWeights: model.tier === 'local',
  };
}

/** USD per MTok → an integer micro-USD price rule; null price = unknown (§2.5). */
export function priceOf(model: LegacyModel): PriceRule | null {
  if (model.tier === 'local') return null;
  if (model.inputPricePerMTok === null || model.outputPricePerMTok === null) return null;
  return {
    base: {
      input: Math.round(model.inputPricePerMTok * 1e6),
      output: Math.round(model.outputPricePerMTok * 1e6),
    },
    currency: 'USD',
  };
}

const legacyByBrand = (brand: ProviderBrand): LegacyProvider | undefined =>
  legacyProviders.find((row) => row.brand === brand);

/** What `providers.catalogue({ brand })` lists, and what a first connect syncs (L04 §5.4). */
export function catalogueEntries(brand: ProviderBrand): LegacyModel[] {
  return legacyByBrand(brand)?.models ?? [];
}

/** The catalogue key of a brand's slug, when the brand maps to models.dev (L04 §5.3). */
export function catalogueKeyOf(brand: ProviderBrand, slug: string): string | null {
  const provider = BRANDS[brand].catalogueProvider;
  return provider ? `${provider}/${slug}` : null;
}

/** Whether the fixture catalogue has an entry for `catalogueKey`. */
export function isCatalogueKey(catalogueKey: string): boolean {
  return SEEDED_BRANDS.some((brand) =>
    catalogueEntries(brand).some((model) => catalogueKeyOf(brand, model.slug) === catalogueKey),
  );
}

/**
 * The profile a catalogue key resolves to without a model row: the fixture's entry for that key,
 * or a text-only skeleton named after the slug (the real Core's merge of an unknown key).
 */
export function catalogueProfile(catalogueKey: string): ModelProfile {
  for (const brand of SEEDED_BRANDS) {
    const entry = catalogueEntries(brand).find(
      (model) => catalogueKeyOf(brand, model.slug) === catalogueKey,
    );
    if (entry) return profileOf(entry, 'native');
  }
  const slug = catalogueKey.slice(catalogueKey.indexOf('/') + 1) || catalogueKey;
  return profileOf(
    {
      id: slug,
      providerId: '',
      name: slug,
      slug,
      contextWindow: 0,
      inputPricePerMTok: null,
      outputPricePerMTok: null,
      capabilities: [],
      enabled: false,
      tier: 'balanced',
      efforts: [],
      available: true,
      profileSource: 'catalogue',
      kind: 'chat',
    },
    'native',
  );
}

export function modelRow(
  connectionId: ConnectionId,
  brand: ProviderBrand,
  model: LegacyModel,
  enabled: boolean,
  runtime: ModelProfile['runtime'] = 'native',
): MockModel {
  return {
    id: `${connectionId}:${model.slug}`,
    connectionId,
    catalogueKey: catalogueKeyOf(brand, model.slug),
    profile: profileOf(model, runtime),
    profileSource: model.tier === 'local' ? 'local-server' : 'catalogue',
    enabled,
    available: true,
    price: priceOf(model),
  };
}

export function emptyConnection(brand: ProviderBrand, id: ConnectionId): MockConnection {
  return {
    id,
    brand,
    name: BRANDS[brand].name,
    baseUrl: null,
    enabled: true,
    removable: false,
    maxInFlight: 4,
    maxConcurrentRuns: null,
    defaultCredentialId: null,
    modelsSyncedAt: null,
    usage: [],
  };
}

export const EMPTY_DEFAULTS: ModelDefaults = {
  chat: null,
  coding: null,
  fast: null,
  title: null,
  fallback: { modelId: null, enabled: true, allowCrossing: false },
  effort: 'medium',
};

/** The demo's credential of a connected fixture provider ("Work key", "System login"…). */
function demoCredential(row: LegacyProvider, connectionId: ConnectionId): MockCredential {
  const kind = row.auth === 'subscription' ? 'cli' : row.auth === 'local' ? 'local' : 'api-key';
  return {
    id: fixtureId('crd', row.id) as CredentialId,
    connectionId,
    kind,
    label: kind === 'cli' ? 'System login' : kind === 'local' ? 'Local server' : 'Work key',
    masked: row.maskedKey ?? null,
    status: row.status === 'error' ? 'error' : 'ok',
    lastError: row.status === 'error' ? 'provider.auth_failed' : null,
    lastTestedAt: null,
    latencyMs: null,
    rotateOnLimit: false,
    plan: row.plan ? { ...row.plan, nameSource: 'user' } : null,
    outcome: row.status === 'error' ? 'auth' : 'ok',
  };
}

function demoSeed(): MockProvidersSeed {
  const connections: MockConnection[] = [];
  const credentials: MockCredential[] = [];
  const models: MockModel[] = [];
  for (const brand of SEEDED_BRANDS) {
    const id = seededConnectionId(brand);
    const legacy = legacyByBrand(brand);
    const connection = emptyConnection(brand, id);
    connections.push(connection);
    if (!legacy || legacy.status === 'disconnected') continue;
    const credential = demoCredential(legacy, id);
    credentials.push(credential);
    connection.defaultCredentialId = credential.id;
    connection.baseUrl = legacy.baseUrl ?? null;
    connection.usage = legacy.usage.map((window) => ({ ...window }));
    const runtime = credential.kind === 'cli' ? 'claude-cli' : 'native';
    for (const model of legacy.models)
      models.push(modelRow(id, brand, model, model.enabled, runtime));
  }
  return {
    connections,
    credentials,
    models,
    defaults: {
      chat: seededModelId('anthropic', 'claude-sonnet-5-5'),
      coding: seededModelId('anthropic', 'claude-opus-5-5'),
      fast: seededModelId('anthropic', 'claude-haiku-5-5'),
      title: seededModelId('openai', 'gpt-6-mini'),
      fallback: { modelId: null, enabled: true, allowCrossing: false },
      effort: 'medium',
    },
  };
}

export function buildProvidersSeed(name: MockSeedName): MockProvidersSeed {
  if (name === 'default') return demoSeed();
  return {
    connections: SEEDED_BRANDS.map((brand) => emptyConnection(brand, seededConnectionId(brand))),
    credentials: [],
    models: [],
    defaults: structuredClone(EMPTY_DEFAULTS),
  };
}

/** `discoverLocal`: Ollama with 2 models in the demo seed, nothing in `?seed=empty` (§3 R-a). */
export function localServersOf(name: MockSeedName): MockLocalServer[] {
  if (name === 'empty') return [];
  return [
    { brand: 'ollama', baseUrl: 'http://127.0.0.1:11434', slugs: ['qwen3-coder:32b', 'llama4:8b'] },
  ];
}
