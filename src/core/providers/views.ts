import { ModelProfileSchema, type ModelProfile } from '@koda/contracts/entities/model';
import {
  type MODEL_CAPABILITIES,
  type CredentialView,
  type ModelView,
  type ProviderView,
  type UsageState,
  type UsageWindowView,
} from '@koda/contracts/entities/provider';
import { brandInfo } from '@koda/contracts/providers/brands';
import { toIso } from '../kernel';
import type { ProvidersContext } from './context';
import { inferredProfile } from './profiles';
import { connectionStatus, deriveCredential } from './status';
import type { ConnectionRow, CredentialRow, ModelRow, WindowRow } from './store';

/** View assembly of L04 §9 (`Provider`, `Credential`, `Model`, `UsageWindow`). */

/** A `cli-event` window without a report for 15 min is `stale` (L04 §4.3, §5.11). */
export const STALE_AFTER_MS = 15 * 60_000;
const DEFAULT_RUNS = { api: 4, cli: 2 } as const;

/**
 * The stored profile, re-validated on read (L04 §2.3: Zod on every read and write). A row that
 * does not parse (a hostile or damaged restored archive) never throws: it reads as the narrowest
 * `inferred` profile of its slug (text only, no tools, no effort control) until the next sync
 * writes it again.
 */
export function profileOf(row: ModelRow): ModelProfile {
  let raw: unknown;
  try {
    raw = JSON.parse(row.profile_json);
  } catch {
    raw = undefined;
  }
  const parsed = ModelProfileSchema.safeParse(raw);
  return parsed.success ? parsed.data : inferredProfile({ slug: row.slug });
}

/**
 * The switch of a model is for the pickers, and they list chat models. A model that hears, speaks or
 * embeds has a switch on no screen, so it is on while its connection lists it. What uses such a model
 * asks for it in its own place (L04 §5.4, R5939).
 */
export const isOn = (row: ModelRow) => row.enabled === 1 || profileOf(row).kind !== 'chat';

type Capability = (typeof MODEL_CAPABILITIES)[number];

export function modelView(ctx: ProvidersContext, row: ModelRow): ModelView {
  const profile = profileOf(row);
  const local = profile.tier === 'local';
  const rule = local || row.catalogue_key === null ? null : ctx.prices.current(row.catalogue_key);
  const price = (micro: number | undefined) =>
    local ? 0 : micro === undefined || rule === null ? null : micro / 1_000_000;
  const caps: Capability[] = [];
  if (profile.input.includes('image')) caps.push('vision');
  if (profile.tools) caps.push('tools');
  if (profile.efforts.length > 0) caps.push('reasoning');
  if (profile.input.includes('audio') || profile.output.includes('audio')) caps.push('audio');
  if (profile.code) caps.push('code');
  if (profile.tier === 'fast') caps.push('fast');
  return {
    id: row.id,
    providerId: row.connection_id,
    name: profile.name,
    slug: row.slug,
    contextWindow: profile.contextWindow,
    runtime: profile.runtime,
    inputPricePerMTok: price(rule?.rule.base.input),
    outputPricePerMTok: price(rule?.rule.base.output),
    capabilities: caps,
    enabled: isOn(row),
    tier: profile.tier,
    ...(profile.description ? { description: profile.description } : {}),
    efforts: profile.efforts,
    available: row.available === 1,
    profileSource: row.profile_source as ModelView['profileSource'],
    kind: profile.kind,
    deprecated: profile.deprecated,
  };
}

function planView(row: CredentialRow): CredentialView['plan'] {
  if (row.plan_name === null) return undefined;
  return {
    name: row.plan_name,
    monthlyUsd: row.plan_monthly_micro === null ? null : row.plan_monthly_micro / 1_000_000,
    nameSource: row.plan_name_source ?? 'user',
  };
}

export function credentialView(
  ctx: ProvidersContext,
  row: CredentialRow,
  defaultId: string | null,
): CredentialView {
  const derived = deriveCredential(row, ctx.secretInfo);
  const plan = planView(row);
  return {
    id: row.id,
    connectionId: row.connection_id,
    kind: row.kind,
    label: row.label,
    ...(row.masked !== null ? { masked: row.masked } : {}),
    status: derived.status,
    ...(derived.lastError !== null ? { lastError: derived.lastError } : {}),
    ...(row.last_tested_at !== null ? { lastTestedAt: toIso(row.last_tested_at) } : {}),
    ...(row.latency_ms !== null ? { latencyMs: row.latency_ms } : {}),
    isDefault: row.id === defaultId,
    rotateOnLimit: row.rotate_on_limit === 1,
    ...(plan ? { plan } : {}),
  };
}

export function isStale(row: WindowRow, now: number): boolean {
  return (
    row.used !== null &&
    row.source === 'cli-event' &&
    row.observed_at !== null &&
    now - row.observed_at >= STALE_AFTER_MS
  );
}

export function windowView(row: WindowRow, now: number): UsageWindowView {
  return {
    id: row.window_key,
    label: row.label,
    used: row.used,
    resetsInSeconds:
      row.resets_at === null ? null : Math.max(0, Math.floor((row.resets_at - now) / 1000)),
    ...(row.observed_at !== null ? { observedAt: toIso(row.observed_at) } : {}),
    stale: isStale(row, now),
  };
}

/** L04 §5.11 rules: `cli` without windows is `unknown`; API keys and local `not-applicable`. */
function usageOf(
  ctx: ProvidersContext,
  def: CredentialRow | undefined,
): { usage: UsageWindowView[]; state: UsageState } {
  if (!def) return { usage: [], state: 'not-applicable' };
  const now = ctx.clock.now();
  const rows = ctx.store.windows(def.id);
  const usage = rows.map((r) => windowView(r, now));
  if (def.kind === 'cli') {
    if (!usage.some((w) => w.used !== null)) return { usage, state: 'unknown' };
    return { usage, state: usage.some((u) => u.stale) ? 'stale' : 'reported' };
  }
  return { usage, state: usage.length > 0 ? 'reported' : 'not-applicable' };
}

/** L04 §9 `description`: a message key by brand; a custom endpoint shows its host. */
function descriptionOf(row: ConnectionRow): string {
  if (row.brand === 'custom' && row.base_url !== null) {
    try {
      return new URL(row.base_url).host;
    } catch {
      return '';
    }
  }
  return `providers:providerDescriptions.${row.brand}`;
}

export function providerView(ctx: ProvidersContext, row: ConnectionRow): ProviderView {
  const creds = ctx.store.credentials(row.id);
  const def = creds.find((c) => c.id === row.default_credential_id);
  const { usage, state } = usageOf(ctx, def);
  const plan = def?.kind === 'cli' ? planView(def) : undefined;
  const auth: ProviderView['auth'] =
    def === undefined
      ? row.brand === 'ollama'
        ? 'local'
        : 'api-key'
      : def.kind === 'cli'
        ? 'subscription'
        : def.kind === 'local'
          ? 'local'
          : 'api-key';
  const baseUrl = row.base_url ?? brandInfo(row.brand).defaultBaseUrl;
  return {
    id: row.id,
    brand: row.brand,
    name: row.name,
    description: descriptionOf(row),
    status: connectionStatus(row, creds, ctx.secretInfo, ctx.boot),
    auth,
    ...(def?.masked ? { maskedKey: def.masked } : {}),
    ...(baseUrl !== null ? { baseUrl } : {}),
    ...(plan ? { plan } : {}),
    usage,
    models: ctx.store.models(row.id).map((m) => modelView(ctx, m)),
    credentials: creds.map((c) => credentialView(ctx, c, row.default_credential_id)),
    usageState: state,
    enabled: row.enabled === 1,
    removable: row.removable === 1,
    maxInFlight: row.max_in_flight,
    maxConcurrentRuns: maxConcurrentRuns(row, def),
  };
}

/** L04 §2.1: null = 4, or 2 when the default credential is `cli` (AC 32). */
export function maxConcurrentRuns(row: ConnectionRow, def: CredentialRow | undefined): number {
  return row.max_concurrent_runs ?? (def?.kind === 'cli' ? DEFAULT_RUNS.cli : DEFAULT_RUNS.api);
}
