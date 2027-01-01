import { BRANDS, TEST_PROVIDER_BRAND, type BrandAuthStyle } from '@koda/contracts/providers/brands';
import { KodaError } from '../kernel';
import type { AuthBinding, CallPolicy } from './funnel';
import type { NetConnection, NetCredential } from './ports';
import { checkBaseUrl } from './url-policy';

/**
 * Where a connection's requests go and how its key travels (L04 §2.1 `base_url`, §5.1, §7).
 * A stored base URL passes the policy of `url-policy.ts` again at every use; a null one is the
 * brand default from `providers/brands.ts`, replaced in test builds by `KODA_TEST_PROVIDER_BASE`
 * (L28 §5.3: every brand, models.dev and the discovery probes point at the fake server).
 */

export interface Endpoint {
  /** Base URL without a trailing slash. */
  base: string;
  origin: string;
  host: string;
  /** Host of a draft base URL (allowed for this call only). */
  draftHost: string | undefined;
  auth: BrandAuthStyle;
  extraHeaders: Readonly<Record<string, string>>;
}

/** Replaces the origin of `url` with `testBase`, keeping the path (`/v1`, `/api/v1`). */
export function withTestBase(url: string, testBase: string | undefined): string {
  if (testBase === undefined) return url;
  const parsed = new URL(url);
  return `${testBase.replace(/\/+$/, '')}${parsed.pathname.replace(/\/+$/, '')}`;
}

function hasKey(credential: NetCredential | null): boolean {
  return credential?.kind === 'api-key';
}

export function endpointOf(
  connection: NetConnection,
  credential: NetCredential | null,
  testBase: string | undefined,
): Endpoint {
  const brand = connection.brand;
  const info = brand === TEST_PROVIDER_BRAND ? undefined : BRANDS[brand];
  let raw = connection.baseUrl;
  if (raw === null) {
    const fallback = info?.defaultBaseUrl ?? null;
    if (fallback === null && testBase === undefined)
      throw new KodaError('provider.invalid_url', { detail: 'no base url for this brand' });
    raw = fallback === null ? (testBase ?? '') : withTestBase(fallback, testBase);
  }
  const checked = checkBaseUrl(raw, { hasKey: hasKey(credential) });
  return {
    base: checked.url,
    origin: checked.origin,
    host: checked.host,
    draftHost: connection.id === null ? checked.host : undefined,
    auth: info?.auth ?? 'bearer',
    extraHeaders: info?.extraHeaders ?? {},
  };
}

/** The key binding of a credential towards its connection's own origin, or none. */
export function authOf(
  endpoint: Endpoint,
  credential: NetCredential | null,
): AuthBinding | undefined {
  if (!credential || credential.kind !== 'api-key') return undefined;
  if (credential.secretRef === null)
    throw new KodaError('secret.not_found', { detail: 'credential has no secret' });
  if (endpoint.auth === 'none') return undefined;
  return { ref: credential.secretRef, style: endpoint.auth, origin: endpoint.origin };
}

/** Per-request limits by purpose (L04 §5.4, §5.5, §5.7, §5.10; L03 §5.11 `catalogue`). */
export const LIMITS = {
  listMs: 15_000,
  discoveryMs: 800,
  lanProbeMs: 3_000,
  firstByteMs: 90_000,
  idleMs: 120_000,
  listBytes: 16 * 1024 * 1024,
  smallBytes: 1024 * 1024,
  modelBytes: 64 * 1024 * 1024,
  catalogueMs: 15_000,
  catalogueConnectMs: 5_000,
  catalogueBytes: 25 * 1024 * 1024,
  pullProgressBytes: 32 * 1024 * 1024,
} as const;

export function policyFor(
  endpoint: Endpoint,
  credential: NetCredential | null,
  limits: { totalMs?: number; maxBytes: number; local?: boolean; firstByteMs?: number },
): CallPolicy {
  return {
    auth: authOf(endpoint, credential),
    extraHeaders: endpoint.extraHeaders,
    firstByteMs: limits.firstByteMs ?? Math.min(LIMITS.firstByteMs, limits.totalMs ?? Infinity),
    idleMs: LIMITS.idleMs,
    totalMs: limits.totalMs,
    maxBodyBytes: limits.maxBytes,
    maxRedirects: 3,
    draftHost: endpoint.draftHost,
    local: limits.local,
  };
}
