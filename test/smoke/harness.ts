import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import type { ProviderBrandName } from '@koda/contracts/providers/brands';
import type { UsageEventInput } from '@koda/contracts/entities/usage';
import type { SecretRef } from '@koda/contracts/entities/vault';
import { createIdGenerator, realClock } from '../../src/core/kernel';
import { createProviderNet, type ModelTarget, type ProviderNet } from '../../src/core/provider-net';
import { inferredProfile } from '../../src/core/providers/profiles';
import { createRedactor } from '../../src/core/secrets';

/**
 * The real-provider smoke harness (L28 §5.8): the Core's own `provider-net` (funnel, egress
 * allow-list, pinned DNS, key injected at send time, one-shot gateway) built with the real clock,
 * a one-key vault and a recorder that keeps the ledger rows in memory. No test hooks are used: the
 * brand's default base URL is called.
 */

/** Brands keyed by an API key, each smoke-tested when `KODA_SMOKE_<BRAND>_KEY` is set. */
export const SMOKE_BRANDS = [
  'anthropic',
  'openai',
  'google',
  'xai',
  'openrouter',
  'mistral',
  'deepseek',
] as const satisfies readonly ProviderBrandName[];
export type SmokeBrand = (typeof SMOKE_BRANDS)[number];

export const envKey = (brand: SmokeBrand): string | undefined => {
  const value = process.env[`KODA_SMOKE_${brand.toUpperCase()}_KEY`]?.trim();
  return value === undefined || value === '' ? undefined : value;
};

export const envModel = (brand: SmokeBrand): string | undefined => {
  const value = process.env[`KODA_SMOKE_${brand.toUpperCase()}_MODEL`]?.trim();
  return value === undefined || value === '' ? undefined : value;
};

/** US$ per million tokens. */
export interface Price {
  input: number;
  output: number;
}

/**
 * A price ceiling for models the bundled catalogue does not price (Mistral, DeepSeek): above
 * every flagship's list price, so the budget check stays an upper bound.
 */
export const CEILING_PRICE: Price = { input: 15, output: 75 };

interface BundledModel {
  cost?: { input?: number; output?: number };
  status?: string;
  tool_call?: boolean;
}

const bundled: Record<string, { models?: Record<string, BundledModel> }> = JSON.parse(
  gunzipSync(
    readFileSync(resolve(import.meta.dirname, '../../resources/catalogue.json.gz')),
  ).toString('utf8'),
) as Record<string, { models?: Record<string, BundledModel> }>;

/** The bundled price of `slug`, or `null` when the catalogue has none. */
export function bundledPrice(brand: SmokeBrand, slug: string): Price | null {
  const cost = bundled[brand]?.models?.[slug]?.cost;
  if (cost?.input === undefined || cost.output === undefined) return null;
  return { input: cost.input, output: cost.output };
}

/**
 * The model to call: `KODA_SMOKE_<BRAND>_MODEL`, else the cheapest current tool-capable model of
 * the bundled catalogue that the vendor lists, else the first listed model.
 */
export function pickModel(brand: SmokeBrand, listed: readonly string[]): string | undefined {
  const pinned = envModel(brand);
  if (pinned !== undefined) return pinned;
  const offered = new Set(listed);
  const priced = Object.entries(bundled[brand]?.models ?? {})
    .filter(([slug, m]) => offered.has(slug) && m.status !== 'deprecated' && m.tool_call === true)
    .map(([slug]) => ({ slug, price: bundledPrice(brand, slug) }))
    .filter((m): m is { slug: string; price: Price } => m.price !== null && m.price.output > 0)
    .sort((a, b) => a.price.output - b.price.output);
  return priced[0]?.slug ?? listed[0];
}

export const KEY_REF = 'secret://sec_01JZSM0KE00000000000000000' as SecretRef;
const PROVIDER_ID = 'prv_01JZSM0KE00000000000000000';
const CREDENTIAL_ID = 'crd_01JZSM0KE00000000000000000';

export interface SmokeNet {
  net: ProviderNet;
  ledger: UsageEventInput[];
  connection: ModelTarget['connection'];
  credential: NonNullable<ModelTarget['credential']>;
  target(slug: string): ModelTarget;
}

export function smokeNet(brand: SmokeBrand, key: string): SmokeNet {
  const clock = realClock;
  const redactor = createRedactor();
  redactor.addSecret('sec_smoke', brand, 'api-key', key);
  const ledger: UsageEventInput[] = [];
  const connection: ModelTarget['connection'] = {
    id: PROVIDER_ID,
    brand,
    baseUrl: null,
    kind: 'catalog',
    name: brand,
  };
  const credential = { id: CREDENTIAL_ID, kind: 'api-key' as const, secretRef: KEY_REF };
  const target = (slug: string): ModelTarget => ({
    modelId: `${PROVIDER_ID}:${slug}`,
    slug,
    profile: inferredProfile({ slug }),
    connection,
    credential,
    source: 'api',
  });
  const net = createProviderNet({
    clock,
    ids: createIdGenerator(clock),
    // The vault of this run holds one key, bound to the brand's origin by the funnel itself.
    secrets: { resolve: () => key },
    redactor,
    usage: { record: (event) => ledger.push(event) },
    effort: { resolve: () => ({ effective: null, adjusted: false }), native: () => null },
    targets: { target: (modelId) => target(modelId.slice(PROVIDER_ID.length + 1)) },
    userHosts: { hosts: () => [] },
  });
  return { net, ledger, connection, credential, target };
}

/** US$ of one call at `price`, from the token counts the ledger row carries. */
export function costUsd(
  usage: { inputTokens?: number | undefined; outputTokens?: number | undefined },
  price: Price,
): number {
  return ((usage.inputTokens ?? 0) * price.input + (usage.outputTokens ?? 0) * price.output) / 1e6;
}
