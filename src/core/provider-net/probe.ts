import { BRANDS, TEST_PROVIDER_BRAND } from '@koda/contracts/providers/brands';
import { KodaError, asKodaError } from '../kernel';
import { httpStatusOf, requestJson, type JsonDeps } from './http-json';
import { OllamaTagsSchema, OllamaVersionSchema, OpenRouterKeySchema } from './listing-schemas';
import type { ListingService } from './listing';
import type { ModelTarget, NetCredential, ProbeInput, ProbeResult } from './ports';
import { LIMITS, endpointOf, policyFor, type Endpoint } from './targets';

/**
 * The connection test (L04 §5.5). Never throws: every failure is a `provider.*` `KodaError` in
 * `{ ok: false }`, its vendor text already redacted by the funnel's error mapping. `latencyMs` is
 * the time to response headers of the first request.
 */

export interface ProbeDeps extends JsonDeps {
  testBase: string | undefined;
  listing: ListingService;
  /**
   * One 1-token generation, purpose `connection-test` (one ledger row), cut at `timeoutMs`
   * (`providers.testTimeoutSeconds`, L04 §5.5) with `provider.timeout`.
   */
  oneToken(target: ModelTarget, timeoutMs: number): Promise<{ latencyMs: number }>;
}

export function createProbe(deps: ProbeDeps) {
  function policy(e: Endpoint, c: NetCredential | null, totalMs: number, local: boolean) {
    return policyFor(e, c, { totalMs, maxBytes: LIMITS.listBytes, local });
  }

  async function oneToken(input: ProbeInput): Promise<ProbeResult> {
    if (!input.oneTokenModel)
      throw new KodaError('provider.no_model', { detail: 'no model for a 1-token test' });
    const { latencyMs } = await deps.oneToken(input.oneTokenModel, input.timeoutMs);
    return { ok: true, latencyMs, models: 0 };
  }

  async function local(input: ProbeInput, timeoutMs: number): Promise<ProbeResult> {
    const { connection } = input;
    const options = { totalMs: timeoutMs, details: false };
    if (connection.brand !== 'ollama') {
      // LM Studio and other local OpenAI-compatible servers: their list is the probe.
      const listed = await deps.listing.list(connection, null, options);
      return { ok: true, latencyMs: listed.latencyMs, models: listed.models.length };
    }
    const e = endpointOf(connection, null, deps.testBase);
    const version = await requestJson(
      deps,
      { url: `${e.base}/api/version` },
      policy(e, null, timeoutMs, true),
      OllamaVersionSchema,
    );
    const tags = await requestJson(
      deps,
      { url: `${e.base}/api/tags` },
      policy(e, null, timeoutMs, true),
      OllamaTagsSchema,
    );
    return { ok: true, latencyMs: version.latencyMs, models: tags.value.models.length };
  }

  async function openRouter(input: ProbeInput): Promise<ProbeResult> {
    const { connection, credential, timeoutMs } = input;
    const e = endpointOf(connection, credential, deps.testBase);
    // The public model list proves nothing about the key (R100): `/key` first, with the key.
    const key = await requestJson(
      deps,
      { url: `${e.base}/key` },
      policy(e, credential, timeoutMs, false),
      OpenRouterKeySchema,
    );
    const listed = await deps.listing.list(connection, credential, { totalMs: timeoutMs });
    const data = key.value.data;
    return {
      ok: true,
      latencyMs: key.latencyMs,
      models: listed.models.length,
      openRouterKey: {
        limitUsd: data.limit ?? null,
        usageUsd: data.usage,
        limitReset: data.limit_reset ?? null,
      },
    };
  }

  async function run(input: ProbeInput): Promise<ProbeResult> {
    const { connection, credential, timeoutMs } = input;
    if (connection.kind === 'local') return local(input, Math.min(timeoutMs, LIMITS.lanProbeMs));
    if (connection.brand === 'openrouter' && credential?.kind === 'api-key')
      return openRouter(input);
    const brand = connection.brand === TEST_PROVIDER_BRAND ? undefined : BRANDS[connection.brand];
    if (brand && brand.listModelsPath === null) {
      if (connection.brand === 'copilot' || connection.brand === 'acp')
        throw new KodaError('provider.subscription_unsupported', { detail: 'CLI runtime (L05)' });
      return oneToken(input);
    }
    try {
      const listed = await deps.listing.list(connection, credential, { totalMs: timeoutMs });
      return { ok: true, latencyMs: listed.latencyMs, models: listed.models.length };
    } catch (error) {
      // A custom endpoint without `/models` is tested with one generation (§5.5).
      if (connection.kind === 'custom' && httpStatusOf(error) === 404 && input.oneTokenModel)
        return oneToken(input);
      throw error;
    }
  }

  return async function probe(input: ProbeInput): Promise<ProbeResult> {
    try {
      return await run(input);
    } catch (error) {
      return { ok: false, error: asKodaError(error) };
    }
  };
}
